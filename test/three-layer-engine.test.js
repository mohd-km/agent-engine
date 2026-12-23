import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENGINE_LAYERS,
  accountState,
  computeQuotaHeadroomFeed,
  createAccountLifecycle,
  createEngineSnapshot,
  createNodeRegistry,
  formatNodeDisplayName,
  setupProvider,
  selectAdaptiveSwarmLevel,
  selectInnerTokenBankRoute,
  summarizeInnerTokenBank,
} from '../src/index.js';

test('3-layer Engine maintains permanent primary node naming and secondary slots', () => {
  assert.deepEqual(ENGINE_LAYERS, ['NODES', 'AGENTS', 'INFERENCE']);
  const reg = createNodeRegistry();
  const initial = reg.list();
  assert.equal(initial.find(n => n.id === 'cloud-a').displayName, 'cloud-a');
  assert.equal(initial.find(n => n.id === 'pc-a').displayName, 'pc-a');

  // Adding a secondary cloud node registers OFF ($0/hr) and formats slot suffix cleanly
  const sec = reg.addSecondary({ provider: 'hetzner', role: 'server' });
  assert.equal(sec.online, false);
  assert.equal(sec.status, 'off');
  assert.equal(sec.displayName, 'cloud-a · cloud-b');
  assert.equal(formatNodeDisplayName({ id: 'cloud-a', role: 'server', seq: 1 }, { multiCloud: true }), 'cloud-a');

  // PC backup refuses while cloud-a is online, succeeds when cloud-a is offline
  assert.equal(reg.togglePcBackup(true).ok, false);
  reg.setNodeState('cloud-a', { online: false, status: 'off' });
  assert.equal(reg.togglePcBackup(true).ok, true);

  // Permanent primary nodes cannot be removed
  assert.throws(() => reg.remove('cloud-a'), /permanent primary node/);
  assert.throws(() => reg.remove('pc-a'), /permanent primary node/);
  assert.equal(reg.remove(sec.id), true);
});

test('Account lifecycle supports add, rename, sign-in, auto-expiry, and reactivation', async () => {
  const t0 = Date.UTC(2026, 11, 22, 12, 0, 0);
  const endsAt = new Date(t0 + 60_000).toISOString();
  const life = createAccountLifecycle();

  const added = life.add({ id: 'acct-b', displayName: 'Work Pool', provider: 'codex', family: 'code_heavy', state: 'active', ends: endsAt }, { now: t0 });
  assert.equal(added.pendingSignIn, true);
  assert.equal(added.state, 'locked');
  assert.equal(accountState(added, t0), 'locked');

  const renamed = life.rename('acct-b', 'Codex Pool B');
  assert.equal(renamed.displayName, 'Codex Pool B');

  const signedIn = life.completeSignIn('acct-b', { now: t0 + 1000 });
  assert.equal(signedIn.pendingSignIn, false);
  assert.equal(signedIn.state, 'active');

  // Auto-expiry excludes account once plan end date is reached
  const expiredList = life.checkAutoExpiry(t0 + 120_000);
  assert.equal(expiredList.length, 1);
  assert.equal(expiredList[0].expired, true);
  assert.equal(expiredList[0].state, 'locked');
  assert.equal(accountState(life.list({ now: t0 + 120_000 })[0]), 'locked');

  // Reactivation requires fresh sign-in
  const reactivated = life.reactivate('acct-b', { state: 'reserve', now: t0 + 130_000 });
  assert.equal(reactivated.expired, false);
  assert.equal(reactivated.pendingSignIn, true);
  const readyAgain = life.completeSignIn('acct-b', { now: t0 + 140_000 });
  assert.equal(readyAgain.state, 'reserve');
});

test('inference setup reports environment readiness without making provider requests', async () => {
  assert.deepEqual(await setupProvider('inference', { id: 'groq', env: {} }),
    { status: 'missing_environment', id: 'groq' });
  assert.deepEqual(await setupProvider('inference', { env: { GROQ_API_KEY: 'test', GROQ_FAST_MODEL: 'example-model' } }),
    [{ id: 'groq', tiers: ['fast'] }]);
});

test('OpenCode Inner Token Bank uses the supplied catalog and enforces quarantine and quality floors', () => {
  const catalog = {
    groq: [{ id: 'helper', tools: true, agentic: true }],
    opencode: [{ id: 'builder', tools: true, agentic: true, quality: 'high' }],
  };
  const summary = summarizeInnerTokenBank(catalog);
  assert.equal(summary.providerCount, 5);
  assert.equal(summary.modelCount, 2);

  const now = Date.now();
  const events = [
    { model: 'helper', ok: false, at: now - 3000 },
    { model: 'helper', ok: false, at: now - 2000 },
    { model: 'helper', ok: false, at: now - 1000 },
  ];
  const fastRoute = selectInnerTokenBankRoute({ catalog, profile: 'stateless_fast', requireTools: true, events, now });
  assert.equal(fastRoute.scorecard['helper'].quarantined, true);
  assert.equal(fastRoute.candidates.includes('helper'), false);

  const heavyRoute = selectInnerTokenBankRoute({ catalog, profile: 'heavy_code', requireTools: true, now });
  assert.deepEqual(heavyRoute.candidates, ['builder']);
});

test('Live quota headroom feed drives Level 1-4 Adaptive Swarm Ladder and auto-downgrades below 20%', () => {
  const highAccounts = [
    { id: 'codex-a', provider: 'codex', state: 'active', quotaPct: 72 },
    { id: 'claude-b', provider: 'claude', state: 'active', quotaPct: 55 },
  ];
  const l4High = selectAdaptiveSwarmLevel('Prove the optimal scheduling bound for parallel workers', { accounts: highAccounts });
  assert.equal(l4High.level, 4);
  assert.equal(l4High.maxRounds, 2);
  assert.equal(l4High.downgraded, false);

  const modAccounts = [{ id: 'codex-a', provider: 'codex', state: 'active', quotaPct: 28 }];
  const l4Mod = selectAdaptiveSwarmLevel('Prove the optimal scheduling bound for parallel workers', { accounts: modAccounts });
  assert.equal(l4Mod.level, 4);
  assert.equal(l4Mod.maxRounds, 1);
  assert.equal(l4Mod.headroom.deepSolverCompressed, true);

  const lowAccounts = [{ id: 'codex-a', provider: 'codex', state: 'active', quotaPct: 14 }];
  const l3Low = selectAdaptiveSwarmLevel('Compare strategic trade-offs versus building our own billing engine', { accounts: lowAccounts });
  assert.equal(l3Low.level, 1);
  assert.equal(l3Low.downgraded, true);

  const snap = createEngineSnapshot({
    nodes: createNodeRegistry().list(),
    agents: highAccounts,
    inference: summarizeInnerTokenBank().providers,
    headroom: computeQuotaHeadroomFeed(highAccounts),
  });
  assert.equal(snap.counts.nodes, 2);
  assert.equal(snap.counts.inferenceProviders, summarizeInnerTokenBank().providerCount);
  assert.equal(snap.headroom.headroomTier, 'high');
});
