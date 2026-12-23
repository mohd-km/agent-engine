import test from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { accountState, failover, WarmWorkerPool } from '../src/index.js';
import { createWorker, executeJob } from '../src/worker.js';

test('off and locked providers never run, and reserve follows active providers', async () => {
  const calls = [];
  const entries = [['locked', 'Locked'], ['off', 'Off'], ['reserve', 'Reserve'], ['active', 'Active']];
  const providers = entries.map(([id, state]) => ({ id, state, run() { calls.push(id); return id; } }));
  const outcome = await failover(providers, 'hello', {
    mode: 'fast', ledger: { available: id => id !== 'active' },
  });
  assert.equal(outcome.result, 'reserve');
  assert.deepEqual(calls, ['reserve']);
  assert.equal(accountState({ state: 'active', pendingSignIn: true }), 'locked');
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
    detect() { assert.fail('Unexpected CLI detection'); },
    inferenceProviders: [{ id: 'never', run() { assert.fail('Unexpected provider call'); } }]
  });
  assert.match(result, /ok/i);
});

test('action or mixed requests cannot enter the deterministic read path', async () => {
  const result = await executeJob({ prompt: 'show my tasks and submit the application', mode: 'fast' }, process.cwd(), {
    readSources: { tasks() { assert.fail('Read bypass should not match'); } },
    detect: async () => [],
    inferenceProviders: [{ id: 'fallback', run: () => 'standard route' }],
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
    detect: async () => [],
    inferenceProviders: [{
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
