import test from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { failover, rankAccounts, WarmWorkerPool } from '../src/index.js';
import { createWorker, executeJob } from '../src/worker.js';

const now = 1_000_000;
const account = (id, state = 'Active') => ({ id, state, family: 'text' });
const snapshot = (remainingPercent, resetAt = now + 100, observedAt = now) => ({
  remainingPercent, resetAt, observedAt
});

test('ranks per-family quota by available percentage and soonest reset on ties', async () => {
  const values = { later: snapshot(60, now + 200), sooner: snapshot(60), low: snapshot(14), stale: snapshot(100, now + 100, now - 60) };
  const ranked = await rankAccounts(Object.keys(values).map(id => account(id)), {
    now, maxAgeMs: 50, family: 'other',
    quota: (id, family) => { assert.equal(family, 'other'); return values[id]; }
  });
  assert.deepEqual(ranked.map(row => row.id), ['sooner', 'later', 'stale', 'low']);
});

test('off and locked accounts never run, and reserve follows active accounts', async () => {
  const entries = [account('locked', 'Locked'), account('off', 'Off'), account('reserve', 'Reserve'), account('active')];
  let probes = 0;
  const outcome = await failover(entries.map(row => ({ ...row, run: () => row.id })), 'hello', {
    mode: 'fast', engine: 'locked', ledger: { available: () => true },
    quota: () => { probes++; return snapshot(50, Date.now() + 10000, Date.now() - 10); }
  });
  assert.equal(outcome.result, 'active');
  assert.equal(probes, 2);
});

test('warm workers are shared, serialized, and cold fallback is limited to startup or pre-dispatch failure', async () => {
  const pool = new WarmWorkerPool();
  let opens = 0;
  let runs = 0;
  let closes = 0;
  let cold = 0;
  const provider = {
    id: 'local',
    async openWorker() {
      opens++;
      return {
        run() { return String(++runs); },
        close() { closes++; }
      };
    },
    run() { cold++; return 'cold'; }
  };
  const opts = { pool, mode: 'fast', ledger: { available: () => true } };
  const results = await Promise.all(['one', 'two'].map(task => failover([provider], task, opts)));
  assert.deepEqual(results.map(row => row.result), ['1', '2']);
  assert.equal(opens, 1);
  const unavailable = { ...provider, id: 'unavailable', openWorker: () => { throw new Error('offline'); } };
  assert.equal((await failover([unavailable], 'test', opts)).result, 'cold');
  const failed = { ...provider, id: 'failed', openWorker: () => ({ run() { throw new Error('uncertain'); } }) };
  await assert.rejects(failover([failed], 'test', opts), /uncertain/);
  assert.equal(cold, 1);
  await pool.close();
  assert.equal(closes, 1);
});

test('deterministic reads finish before selecting any worker', async () => {
  const result = await executeJob({ prompt: 'sync health', mode: 'fast' }, process.cwd(), {
    readSources: { health: { status: 'ok' } },
    fastAccounts: [{ id: 'never', run() { assert.fail('Unexpected provider call'); } }]
  });
  assert.match(result, /ok/i);
});

test('action or mixed requests cannot enter the deterministic read path', async () => {
  const result = await executeJob({ prompt: 'show my tasks and submit the application', mode: 'fast' }, process.cwd(), {
    readSources: { tasks() { assert.fail('Read bypass should not match'); } },
    fastAccounts: [{ id: 'fallback', run: () => 'standard route' }],
    ledger: { available: () => true }
  });
  assert.equal(result, 'standard route');
});

test('authenticated HTTP requests reuse a warm worker and close it with the server', async t => {
  let open = 0;
  let runs = 0;
  let close;
  const closed = new Promise(resolve => { close = resolve; });
  const server = createWorker({
    token: 'worker-fixture',
    ledger: { available: () => true },
    fastAccounts: [{
      id: 'warm-fixture',
      openWorker() { open++; return { run: () => String(++runs), close }; },
      run() { assert.fail('Unexpected cold fallback'); }
    }]
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/run`;
  const send = async () => {
    const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer worker-fixture' },
      body: JSON.stringify({ prompt: 'example request', mode: 'fast' }) });
    return (await response.json()).result;
  };
  assert.deepEqual([await send(), await send()], ['1', '2']);
  assert.equal(open, 1);
  server.close();
  await closed;
});
