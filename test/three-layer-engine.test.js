import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ENGINE_LAYERS,
  accountState,
  computeQuotaHeadroomFeed,
  createAccountLifecycle,
  createEngineSnapshot,
  createNodeRegistry,
  createOnboardingController,
  formatNodeDisplayName,
  rankAccounts,
  selectAdaptiveSwarmLevel,
  selectInnerTokenBankRoute,
  summarizeInnerTokenBank,
} from '../src/index.js';

test('3-layer Engine maintains permanent primary node naming and secondary slots', () => {
  assert.deepEqual(ENGINE_LAYERS, ['NODES', 'AGENTS', 'INFERENCE']);
  const reg = createNodeRegistry();
  const initial = reg.list();
  assert.equal(initial.find(n => n.id === 'mkm-cloud').displayName, 'mkm-cloud');
  assert.equal(initial.find(n => n.id === 'mkm-pc').displayName, 'mkm-pc');

  // Adding a secondary cloud node registers OFF ($0/hr) and formats slot suffix cleanly
  const sec = reg.addSecondary({ provider: 'hetzner', role: 'server' });
  assert.equal(sec.online, false);
  assert.equal(sec.status, 'off');
  assert.equal(sec.displayName, 'mkm-cloud · cloud-b');
  assert.equal(formatNodeDisplayName({ id: 'mkm-cloud', role: 'server', seq: 1 }, { multiCloud: true }), 'mkm-cloud');

  // PC backup refuses while mkm-cloud is online, succeeds when mkm-cloud is offline
  assert.equal(reg.togglePcBackup(true).ok, false);
  reg.setNodeState('mkm-cloud', { online: false, status: 'off' });
  assert.equal(reg.togglePcBackup(true).ok, true);

  // Permanent primary nodes cannot be removed
  assert.throws(() => reg.remove('mkm-cloud'), /permanent primary node/);
  assert.throws(() => reg.remove('mkm-pc'), /permanent primary node/);
  assert.equal(reg.remove(sec.id), true);
});

test('Account lifecycle supports add, rename, sign-in, auto-expiry, and reactivation', async () => {
  const t0 = Date.UTC(2026, 11, 22, 12, 0, 0);
  const endsAt = new Date(t0 + 60_000).toISOString();
  const life = createAccountLifecycle();

  const added = life.add({ id: 'acct-b', displayName: 'Work Pool', provider: 'codex', family: 'code_heavy', state: 'active', ends: endsAt }, { now: t0 });
  assert.equal(added.pendingSignIn, true);
  assert.equal(added.state, 'off');
  assert.equal(accountState(added, t0), 'off');

  const renamed = life.rename('acct-b', 'Codex Pool B');
  assert.equal(renamed.displayName, 'Codex Pool B');

  const signedIn = life.completeSignIn('acct-b', { now: t0 + 1000 });
  assert.equal(signedIn.pendingSignIn, false);
  assert.equal(signedIn.state, 'active');

  // Auto-expiry excludes account once plan end date is reached
  const expiredList = life.checkAutoExpiry(t0 + 120_000);
  assert.equal(expiredList.length, 1);
  assert.equal(expiredList[0].expired, true);
  assert.equal(expiredList[0].state, 'off');
  const ranked = await rankAccounts(life.list({ now: t0 + 120_000 }));
  assert.equal(ranked.length, 0);

  // Reactivation requires fresh sign-in
  const reactivated = life.reactivate('acct-b', { state: 'reserve', now: t0 + 130_000 });
  assert.equal(reactivated.expired, false);
  assert.equal(reactivated.pendingSignIn, true);
  const readyAgain = life.completeSignIn('acct-b', { now: t0 + 140_000 });
  assert.equal(readyAgain.state, 'reserve');
});

test('Zero-copy-paste autonomous provider onboarding runs CLI -> PC browser -> Waiting OTP/Done auto-resume', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-engine-onboard-'));
  const jobsFile = path.join(dir, 'onboard-jobs.json');
  try {
    let browserCalls = 0;
    const controller = createOnboardingController({
      jobsFile,
      cliAdapter: async () => ({ ok: false, reason: 'No local CLI token found' }),
      browserAdapter: async ({ resumeNote, resumeDone }) => {
        browserCalls += 1;
        if (!resumeNote && !resumeDone) {
          return { ok: false, gateType: '2FA/OTP', prompt: 'Enter 6-digit OTP to finish sign-in.' };
        }
        return { ok: true, keyRef: 'secret:GROQ_API_KEY' };
      },
    });

    // Auto mode pauses at 2FA/OTP and creates a waiting task
    const paused = await controller.start({ kind: 'inference', provider: 'groq', mode: 'auto', initialState: 'active' });
    assert.equal(paused.status, 'waiting_human');
    assert.equal(paused.stage, 'waiting_human');
    assert.equal(paused.gateType, '2FA/OTP');
    assert.ok(paused.waitingTaskId);

    const found = await controller.findByWaitingTaskId(paused.waitingTaskId);
    assert.equal(found.id, paused.id);

    // Waiting OTP reply auto-resumes without persisting raw OTP to disk
    const resumed = await controller.resume({ waitingTaskId: paused.waitingTaskId, note: '482910' });
    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.stage, 'verified');
    assert.equal(resumed.keyRef, 'secret:GROQ_API_KEY');
    assert.equal(browserCalls, 2);

    const diskText = await fs.readFile(jobsFile, 'utf8');
    assert.equal(diskText.includes('482910'), false);

    // Manual mode registers a cloud node OFF ($0/hr) directly
    const manualNode = await controller.start({
      kind: 'node',
      provider: 'hetzner',
      mode: 'manual',
      secretRef: 'secret:HETZNER_API_TOKEN',
    });
    assert.equal(manualNode.status, 'completed');
    assert.equal(manualNode.initialState, 'off');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('OpenCode Inner Token Bank has 13 providers / 27 models and enforces quarantine and quality floors', () => {
  const summary = summarizeInnerTokenBank();
  assert.equal(summary.providerCount, 13);
  assert.equal(summary.modelCount, 27);

  const now = Date.now();
  const events = [
    { model: 'groq/openai/gpt-oss-120b', ok: false, at: now - 3000 },
    { model: 'groq/openai/gpt-oss-120b', ok: false, at: now - 2000 },
    { model: 'groq/openai/gpt-oss-120b', ok: false, at: now - 1000 },
  ];
  const fastRoute = selectInnerTokenBankRoute({ profile: 'stateless_fast', requireTools: true, events, now });
  assert.equal(fastRoute.scorecard['groq/openai/gpt-oss-120b'].quarantined, true);
  assert.equal(fastRoute.candidates.includes('groq/openai/gpt-oss-120b'), false);

  const heavyRoute = selectInnerTokenBankRoute({ profile: 'heavy_code', requireTools: true, now });
  assert.equal(heavyRoute.candidates.includes('ollama/qwen3:8b'), false);
  assert.equal(heavyRoute.candidates.includes('github/openai/gpt-4o-mini'), false);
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
  assert.equal(snap.counts.inferenceProviders, 13);
  assert.equal(snap.headroom.headroomTier, 'high');
});
