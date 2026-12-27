import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DESKTOP_RAM_FLOOR_BYTES, EXECUTION_TIERS, failover, modeForTier, normalizeExecutionTier,
  requiresAgentic, schedule, selectForTier,
} from '../src/index.js';

const GB = 1024 ** 3;
const cli = (id, extra = {}) => ({ id, type: 'cli', state: 'active', ...extra });

test('tiers normalize and map to model modes without naming a model', () => {
  assert.deepEqual([...EXECUTION_TIERS], ['t0_deterministic', 't1_fast', 't2_think']);
  assert.equal(normalizeExecutionTier('THINK'), 't2_think');
  assert.equal(normalizeExecutionTier(undefined), 't1_fast');
  assert.equal(modeForTier('t0_deterministic'), null);
  assert.equal(modeForTier('t2_think'), 'think');
  assert.throws(() => normalizeExecutionTier('t9_magic'), /Invalid execution tier/);
});

test('tier 0 never selects a provider or model', async () => {
  const out = await selectForTier([cli('a')], { execution_tier: 't0_deterministic' });
  assert.equal(out.deterministic, true);
  assert.equal(out.provider, null);
});

test('the model comes from the injected resolver, not from the caller', async () => {
  const seen = [];
  const out = await selectForTier([cli('a', { tiers: ['fast', 'think'] })], { execution_tier: 't2_think' },
    { resolveModel: (provider, mode) => { seen.push([provider.id, mode]); return `catalog-${mode}`; } });
  assert.deepEqual(seen, [['a', 'think']]);
  assert.equal(out.model, 'catalog-think');
});

test('text-only providers are never chosen for write, code or browser jobs', async () => {
  const providers = [
    { id: 'gateway', type: 'api', state: 'active', textOnly: true, quotaPct: 100 },
    cli('agent', { quotaPct: 20 }),
  ];
  for (const job of [{ write: true }, { capability: 'code_heavy' }, { browser: true }]) {
    assert.equal(requiresAgentic(job), true);
    const out = await selectForTier(providers, { ...job, execution_tier: 't1_fast' });
    assert.equal(out.provider.id, 'agent');
    assert.deepEqual(out.skipped, [{ id: 'gateway', reason: 'text_only' }]);
  }
  const plain = await selectForTier(providers, { execution_tier: 't1_fast' });
  assert.equal(plain.provider.id, 'gateway');
  const onlyText = await selectForTier([providers[0]], { write: true, execution_tier: 't1_fast' });
  assert.equal(onlyText.blocked, true);
});

test('failover skips text-only providers for agentic jobs', async () => {
  const calls = [];
  const providers = [
    { id: 'gateway', type: 'api', state: 'active', agentic: true, textOnly: true, run() { calls.push('gateway'); return 'x'; } },
    cli('agent', { run() { calls.push('agent'); return 'ok'; } }),
  ];
  const out = await failover(providers, 'edit the file', { mode: 'fast', agentic: true });
  assert.equal(out.result, 'ok');
  assert.deepEqual(calls, ['agent']);
});

test('the quota pulse refreshes readings right before selection', async () => {
  const providers = [cli('a', { quotaPct: 90 }), cli('b', { quotaPct: 40 })];
  const out = await selectForTier(providers, { execution_tier: 't1_fast' },
    { probe: async account => ({ quotaPct: account.id === 'a' ? 5 : 80 }) });
  assert.equal(out.provider.id, 'b');
  assert.equal(out.pulse, 'fresh');
});

test('a slow probe keeps the last known reading and is marked stale', async () => {
  const out = await selectForTier([cli('a', { quotaPct: 70 })], { execution_tier: 't1_fast' },
    { probe: () => new Promise(() => {}), timeoutMs: 20 });
  assert.equal(out.provider.id, 'a');
  assert.equal(out.pulse, 'stale');
});

test('work spills over to a reserve account only when active accounts are below the floor', async () => {
  const providers = [cli('main', { quotaPct: 50 }), cli('spare', { state: 'reserve', quotaPct: 100 })];
  const normal = await selectForTier(providers, { execution_tier: 't1_fast' });
  assert.equal(normal.provider.id, 'main');
  assert.equal(normal.spilled, false);
  const low = await selectForTier(providers, { execution_tier: 't1_fast' },
    { probe: async account => (account.id === 'main' ? { quotaPct: 4 } : {}) });
  assert.equal(low.provider.id, 'spare');
  assert.equal(low.spilled, true);
  const alone = await selectForTier([cli('main', { quotaPct: 4 })], { execution_tier: 't1_fast' });
  assert.equal(alone.provider.id, 'main');
});

test('locked and cooling accounts are skipped', async () => {
  const out = await selectForTier([cli('a', { state: 'locked' }), cli('b', { cooling: true }), cli('c')], { execution_tier: 't1_fast' });
  assert.equal(out.provider.id, 'c');
  assert.deepEqual(out.skipped.map(s => s.reason), ['locked', 'cooling']);
});

test('a desktop node keeps a 2 GB memory floor, a cloud node does not', async () => {
  assert.equal(DESKTOP_RAM_FLOOR_BYTES, 2 * GB);
  const node = (kind, freeBytes) => ({
    id: kind, kind, concurrency: 1,
    async health() { return { healthy: true, freeBytes, running: 0 }; },
    async dispatch() { return kind; },
  });
  assert.equal(await schedule([node('pc', 3 * GB)], { ramBytes: 1 * GB }, 'auto'), 'pc');
  await assert.rejects(schedule([node('pc', 1.5 * GB)], { ramBytes: 1 * GB }, 'auto'), /No healthy node|capacity/);
  assert.equal(await schedule([node('cloud', 1.5 * GB)], { ramBytes: 1 * GB }, 'auto'), 'cloud');
});
