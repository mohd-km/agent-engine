import test from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { accountState, computeQuotaHeadroomFeed, effectiveQuotaPct, failover, selectBestAccount, WarmWorkerPool } from '../src/index.js';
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

test('effectiveQuotaPct computes min(5h, weekly) so a 100% 5h window never masks a low weekly limit', () => {
  const now = Date.parse('2026-12-23T16:30:00Z');
  const primary = {
    weekly: { remainingPct: 46, resetTime: '2026-12-26T22:00:00Z' },
    fiveHour: { remainingPct: 100, resetTime: '2026-12-23T21:30:00Z', disabled: false },
  };
  const exhaustedWeekly = {
    weekly: { remainingPct: 0, resetTime: '2026-12-25T12:00:00Z' },
    fiveHour: { remainingPct: 100, disabled: true },
  };
  const resetPassed = {
    weekly: { remainingPct: 10, resetTime: '2026-12-23T12:00:00Z' },
    fiveHour: { remainingPct: 80, resetTime: '2026-12-23T21:00:00Z' },
  };
  assert.equal(effectiveQuotaPct(primary, now), 46);
  assert.equal(effectiveQuotaPct(exhaustedWeekly, now), 0);
  assert.equal(effectiveQuotaPct(resetPassed, now), 80);

  const feed = computeQuotaHeadroomFeed([
    { id: 'acct-active', state: 'active', ...primary },
    { id: 'acct-exhausted', state: 'active', ...exhaustedWeekly },
    { id: 'acct-reserve', state: 'reserve', quotaPct: 100 },
  ], { now });
  assert.equal(feed.maxPoolPct, 46);
  assert.equal(feed.eligiblePools, 1);
});

test('selectBestAccount enforces generic reserve lockout for any account and prioritizes soonest weekly reset', () => {
  const now = Date.parse('2026-12-23T16:30:00Z');
  const accounts = [
    {
      id: 'acct-a', state: 'reserve',
      weekly: { remainingPct: 80, resetTime: '2026-12-26T12:00:00Z' },
      fiveHour: { remainingPct: 100, resetTime: '2026-12-23T21:30:00Z' },
    },
    {
      id: 'acct-b', state: 'active',
      weekly: { remainingPct: 70, resetTime: '2026-12-25T12:00:00Z' },
      fiveHour: { remainingPct: 90, resetTime: '2026-12-23T21:30:00Z' },
    },
    {
      id: 'acct-c', state: 'active',
      weekly: { remainingPct: 85, resetTime: '2026-12-27T12:00:00Z' },
      fiveHour: { remainingPct: 100, resetTime: '2026-12-23T21:30:00Z' },
    },
    {
      id: 'acct-d', state: 'active', owner_locked: true, quotaPct: 100,
    },
  ];
  // Within 25pp headroom gap, acct-b resets sooner (25 Dec vs 27 Dec) so it drains first
  const pick1 = selectBestAccount(accounts, { now });
  assert.equal(pick1.blocked, false);
  assert.equal(pick1.account.id, 'acct-b');

  // Flipping acct-b to reserve immediately locks it out too -> picks acct-c
  const flipped = accounts.map(a => a.id === 'acct-b' ? { ...a, state: 'reserve' } : a);
  const pick2 = selectBestAccount(flipped, { now });
  assert.equal(pick2.account.id, 'acct-c');

  // When all active accounts are exhausted, reserve is refused without confirmReserve
  const allActiveOut = accounts.map(a => a.state === 'active' ? { ...a, weekly: { remainingPct: 0, resetTime: '2026-12-26T12:00:00Z' }, fiveHour: { remainingPct: 90 } } : a);
  const blocked = selectBestAccount(allActiveOut, { now });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.account, null);
  assert.equal(blocked.candidate.id, 'acct-a');

  // With confirmReserve: true, reserve account is allowed (never owner_locked acct-d)
  const confirmed = selectBestAccount(allActiveOut, { now, confirmReserve: true });
  assert.equal(confirmed.blocked, false);
  assert.equal(confirmed.account.id, 'acct-a');
});
