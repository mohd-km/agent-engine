import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runCli } from '../src/cli-runner.js';
import {
  Ledger, accountState, apiProvider, createAccountLifecycle, createDualTokenBank, failover,
  INNER_TOKEN_BANK_PROVIDERS, probeAccount, quotaFamily, runSharedWatch, scoreInnerTokenBankTelemetry,
  selectCatalogModels, selectInnerTokenBankRoute, sharedWatch, shouldAutoPromoteThink, updateProfile, wireLocal,
} from '../src/index.js';

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'frontier-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('new generations promote at the burn boundary, while same-generation premium stays out', () => {
  const models = [
    { slug: 'line-6.10-skylark', description: 'Most capable flagship', priority: 1 },
    { slug: 'line-6.9-oak', priority: 2 },
    { slug: 'line-6.9-cedar', premium: true, priority: 1 },
    { slug: 'line-6.8-elm', priority: 3 },
  ];
  const choose = burn => selectCatalogModels({ models }, { telemetry: {
    [models[0].slug]: { medianBurnTokens: burn }, [models[1].slug]: { medianBurnTokens: 100 },
  } });
  for (const burn of [undefined, 80, 150]) assert.deepEqual(choose(burn),
    { fast: models[1].slug, think: models[0].slug });
  assert.deepEqual(choose(151), { fast: models[3].slug, think: models[1].slug });
});

test('quality and measured latency remove dominated models regardless of catalog order', () => {
  const data = [{ id: 'old', quality: 70, latencyMs: 200 }, { id: 'new', quality: 90, latencyMs: 100 }];
  assert.equal(selectCatalogModels({ data }).fast, 'new');
});

test('quota buckets follow catalog roles, ordered aliases and explicit shared families', () => {
  const provider = { id: 'lab', quotaFamilies: { fast: 'swift', think: 'deep' } };
  const catalog = { roles: { fast: 'pine', think: 'elm' }, order: { think: ['ash'] } };
  assert.equal(quotaFamily(provider, 'Pine (low)', catalog), 'lab|swift');
  assert.equal(quotaFamily(provider, 'ash', catalog), 'lab|deep');
  assert.equal(quotaFamily(provider, 'yew', { order: [{ id: 'yew', family: 'common' }] }), 'lab|common');
  assert.throws(() => quotaFamily(provider, 'unknown', catalog));
});

test('stateless helpers cannot join tool chains and clean first passes must reach 85%', () => {
  for (const id of ['opencode', 'vercel_gateway', 'openrouter_budget']) {
    assert.equal(INNER_TOKEN_BANK_PROVIDERS[id].dynamic_models, true);
    assert.equal(INNER_TOKEN_BANK_PROVIDERS[id].models, undefined);
  }
  const item = id => [{ id, tools: true, agentic: true, quality: 'high', usdPer1M: 0 }];
  const catalog = { opencode: item('worker'), groq: item('helper'), cloudflare_ai: item('edge') };
  const events = Array.from({ length: 20 }, (_, i) => ({ model: 'worker', ok: true, retries: i < 3 ? 1 : 0 }));
  assert.deepEqual(selectInnerTokenBankRoute({ catalog, events, requireTools: true }).candidates, ['worker']);
  events[3].firstPass = false;
  assert.equal(scoreInnerTokenBankTelemetry(events).worker.cleanFirstPassPct, 80);
  assert.equal(selectInnerTokenBankRoute({ catalog, events, requireTools: true }).selected, null);
});

test('HTTP adapters normalize tool continuations without mutating history and isolate JSON settings', async () => {
  const history = [{ role: 'assistant', tool_calls: [{}], content: null }];
  const bodies = [];
  const make = id => apiProvider({ id, baseUrl: 'https://gateway.example/v1', fastModel: 'sample',
    fetcher: async (_, options) => {
      bodies.push(JSON.parse(options.body));
      return Response.json({ choices: [{ message: { content: '{}' } }] });
    } });
  await make('cloudflare_ai').run('continue', 'fast', { history });
  await make('nvidia').run('answer', 'fast', { json: true });
  await make('nvidia').run('answer', 'fast');
  assert.equal(history[0].content, null);
  assert.equal(bodies[0].messages[0].content, '');
  assert.deepEqual(bodies[1].response_format, { type: 'json_object' });
  assert.deepEqual(bodies[1].chat_template_kwargs, { enable_thinking: false });
  assert.equal(bodies[2].response_format, undefined);
});

test('OpenCode receives the workspace as a single argument and the prompt on stdin', {
  skip: process.platform === 'win32' ? 'Windows .cmd shims do not accept Windows workspace paths with spaces/backslashes' : false,
}, async t => {
  const workspace = await scratch(t);
  const command = join(workspace, 'opencode');
  await writeFile(command, '#!/bin/sh\nprintf "%s\\n" "$@"\ncat\n', { mode: 0o700 });
  const result = await runCli('hello', { workspace, command });
  assert.equal(result.stdout, 'run\n--dir\n' + workspace + '\nhello');
});

test('owner locks block mutation, provisioning, probing and dispatch before side effects', async () => {
  for (const policy of [{ owner_locked: true }, { subscription_policy: 'owner_locked' }]) {
    const seat = { id: 'one', ...policy, run: assert.fail };
    assert.equal(accountState(seat), 'locked');
    assert.equal(await probeAccount(seat, { find: assert.fail }), false);
    assert.equal((await wireLocal('one', seat, { apply: true, install: assert.fail })).status, 'blocked');
    const life = createAccountLifecycle([seat]);
    for (const name of ['rename', 'setState', 'completeSignIn', 'expire', 'reactivate']) {
      assert.throws(() => life[name]('one', 'active'), /owner_locked/);
    }
    await assert.rejects(failover([seat], 'hello', { ledger: { available: assert.fail } }), /All providers failed/);
  }
});

test('shared watch runs once per UTC day and restores reserve only on verified renewal', async t => {
  const file = join(await scratch(t), 'seats.json');
  const at = Date.UTC(2030, 0, 2);
  const seat = { id: 'shared', state: 'reserve', subscription_policy: 'shared_watch' };
  const seats = [seat, { ...seat, id: 'private', owner_locked: true }, { id: 'manual', state: 'active' }];
  await writeFile(file, JSON.stringify(seats));
  const signals = Object.fromEntries(seats.map(s => [s.id, { at, status: 'expired' }]));
  const results = await Promise.all([runSharedWatch(file, signals, at), runSharedWatch(file, signals, at)]);
  assert.deepEqual(results.map(x => x.changed).sort(), [0, 1]);
  const next = JSON.parse(await readFile(file));
  assert.deepEqual(next.slice(1), seats.slice(1));
  assert.equal(next[0].state, 'locked');
  assert.equal(next[0].subscription_status, 'dormant');
  const tomorrow = at + 86400000;
  const renew = verified => sharedWatch(next, { shared: { at: tomorrow, status: 'renewed', verified } }, tomorrow)[0];
  assert.equal(renew(false).state, 'locked');
  assert.equal(renew(true).state, 'reserve');
  assert.deepEqual(sharedWatch(next, signals, tomorrow), next);
});

test('scheduler hook consumes only a local snapshot', async t => {
  const dir = await scratch(t);
  const file = join(dir, 'accounts.json');
  const spec = join(dir, 'observations.json');
  await writeFile(file, JSON.stringify([{ id: 'sample', state: 'active', subscription_policy: 'shared_watch' }]));
  await writeFile(spec, JSON.stringify({ sample: { status: 'expired', at: Date.now() } }));
  assert.equal(JSON.parse(execFileSync(process.execPath, ['src/cli.js', '--shared-watch', file, '--spec', spec])).changed, 1);
});

test('matching subjects in different harnesses stay isolated', () => {
  const profiles = ['first', 'second'].map(harness => ({ harness, sub: 'common', state: 'active' }));
  assert.deepEqual(updateProfile(profiles, profiles[0], 'locked').map(p => p.state), ['locked', 'active']);
  assert.throws(() => updateProfile(profiles, { ...profiles[0], owner_locked: true }, 'active'));
});

test('Think promotion requires exact unheld active headroom, including the 40% boundary', () => {
  const pool = { family: 'lab|think', quotaFamily: 'lab|think', role: 'think', remainingPct: 40 };
  assert.equal(shouldAutoPromoteThink([pool]), true);
  for (const change of [{ held: true }, { cooling: true }, { owner_locked: true }, { state: 'reserve' },
    { quotaFamily: 'lab|fast' }, { remainingPct: 39 }, { role: 'fast' }]) {
    assert.equal(shouldAutoPromoteThink([{ ...pool, ...change }]), false);
  }
});

test('independent worker instances share locked completion cursors and protect reserve', async t => {
  const file = join(await scratch(t), 'holds.json');
  const providers = ['spare', 'west', 'east'].map(id => ({
    id, type: 'api', state: id === 'spare' ? 'reserve' : 'active', run: async () => id,
  }));
  const run = mode => failover(providers, 'hello', { mode, ledger: new Ledger(file),
    tokenBank: createDualTokenBank({ frontier_pool: ['east', 'west'] }) }).then(r => r.provider);
  assert.equal(await run('fast'), 'east');
  assert.equal(await run('think'), 'east');
  assert.equal(await run('fast'), 'west');
  assert.equal(JSON.parse(await readFile(file + '.fast.json')).completed, 'west');
  assert.deepEqual((await Promise.all([run('fast'), run('fast')])).sort(), ['east', 'west']);
});

test('worker reloads watched account state and honors locks before API discovery or CLI provisioning', async t => {
  const { executeJob } = await import('../src/worker.js');
  const { setupProvider } = await import('../src/index.js');
  const accountFile = join(await scratch(t), 'seats.json');
  const options = { accountFile, inferenceProviders: [{ id: 'api', run: () => 'ok' }],
    ledger: { available: async () => true } };
  const run = () => executeJob({ engine: 'inference', prompt: 'hello' }, '.', options);
  await writeFile(accountFile, '[]');
  assert.equal(await run(), 'ok');
  await writeFile(accountFile, JSON.stringify([{ id: 'api', owner_locked: true },
    { id: 'cli:sample', subscription_policy: 'owner_locked' }]));
  await assert.rejects(run(), /All providers failed/);
  assert.equal((await setupProvider('agent', { accountFile, id: 'sample', apply: true })).status, 'blocked');
  await assert.rejects(apiProvider({ id: 'openrouter', discover: true, owner_locked: true,
    fetcher: assert.fail }).run('hello', 'fast'), /locked/);
});

test('agentic failover skips helpers and demoted gateways', async () => {
  const providers = [{ id: 'helper', agentic: false, run: assert.fail },
    { id: 'weak', agentic: true, run: assert.fail }, { id: 'ready', agentic: true, run: () => 'ok' }];
  const result = await failover(providers, 'hello', { agentic: true, scorecard: { weak: { demoted: true } },
    ledger: { available: async () => true } });
  assert.equal(result.provider, 'ready');
});

test('automatic promotion checks both family and account holds and leaves explicit Fast unchanged', async () => {
  const provider = { id: 'lab', run: (_, tier) => tier };
  const headroom = [{ id: 'lab', role: 'think', family: 'lab|think', quotaFamily: 'lab|think', remainingPct: 40 }];
  const run = (hold, mode = 'auto') => failover([provider], 'hello', {
    headroom, mode, ledger: { available: id => id !== hold },
  }).then(r => r.result);
  assert.equal(await run(), 'think');
  assert.equal(await run('lab|think'), 'fast');
  assert.equal(await run(null, 'fast'), 'fast');
});
