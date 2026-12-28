import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  apiProvider, checkNodeEligibility, configuredProviders, ensureSkills, failover, installTool, loadBlueprints,
  loadNodes, registerNode, remoteNode, schedule, validateBlueprints, wireLocal,
} from '../src/index.js';
import { createWorker, executeJob } from '../src/worker.js';
import { effectiveCost, totalCost } from '../showcase/engine-cost.js';
import { checkShowcase } from '../scripts/check-release.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const gib = 1024 ** 3;
const { codex } = await loadBlueprints();

async function scratch(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-mesh-stream-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('blueprints validate probe, capacity, and allowed fields', () => {
  assert.deepEqual([codex.minPcRamGb, codex.minCloudRamGb, codex.minDiskGb], [3, 4, 10]);
  assert.throws(() => validateBlueprints({ codex: { ...codex, minDiskGb: -1 } }), /Invalid CLI blueprint/);
  assert.throws(() => validateBlueprints({ codex: { ...codex, minPcRamGb: '3' } }), /Invalid CLI blueprint/);
  assert.throws(() => validateBlueprints({ codex: { ...codex, healthProbe: { cmd: 'codex', args: [], okPattern: '[' } } }),
    /Invalid CLI blueprint/);
  assert.equal(validateBlueprints({ codex: { ...codex, unexpectedField: true } }).codex.unexpectedField, undefined);
});

test('eligibility gates live free RAM and disk at exact thresholds', () => {
  for (const [kind, ram] of [['local', 3], ['pc', 3], ['cloud', 4]]) {
    const node = { kind };
    const exact = { freeBytes: ram * gib, freeDiskBytes: 10 * gib };
    assert.deepEqual(checkNodeEligibility(node, codex, exact), { eligible: true, reasons: [] });
    assert.equal(checkNodeEligibility(node, codex, { ...exact, freeBytes: exact.freeBytes - 1 }).eligible, false);
    assert.equal(checkNodeEligibility(node, codex, { ...exact, freeDiskBytes: exact.freeDiskBytes - 1 }).eligible, false);
    for (const freeDiskBytes of [null, undefined, '100000000000', NaN, -1, Infinity]) {
      assert.equal(checkNodeEligibility(node, codex, { ...exact, freeDiskBytes }).eligible, false);
    }
  }
});

test('provisioning checks capacity first, installs by fixed recipe, and waits for local sign-in', async () => {
  const events = [];
  const options = {
    find: async () => { events.push('find'); return events.includes('install'); },
    install: id => installTool(id, { platform: 'linux', run: async (cmd, args) => {
      events.push('install');
      assert.deepEqual([cmd, args], ['npm', ['install', '--global', '@openai/codex']]);
    } }),
    probe: async () => { events.push('probe'); return false; },
    link: async () => assert.fail('Skill linking requires a successful probe'),
  };
  assert.equal((await wireLocal('codex', codex, { ...options, apply: true, health: { freeBytes: 2 * gib } })).status, 'deferred');
  const health = { freeBytes: 3 * gib, freeDiskBytes: 10 * gib };
  assert.equal((await wireLocal('codex', codex, { ...options, health })).status, 'planned');
  assert.deepEqual(events, []);
  assert.equal((await wireLocal('codex', codex, { ...options, health, apply: true })).status, 'awaiting_sign_in');
  assert.deepEqual(events, ['find', 'install', 'find', 'probe']);
  assert.equal((await wireLocal('codex', codex, { ...options, health, apply: true, probe: async () => {
    throw new Error('Probe timed out');
  } })).status, 'failed');
});

test('skill links preserve existing files and require a SKILL.md', async t => {
  const dir = await scratch(t);
  const target = path.join(dir, 'skills');
  for (const name of ['existing', 'selected', 'invalid', 'skills']) await fs.mkdir(path.join(dir, name));
  for (const name of ['existing', 'selected']) await fs.writeFile(path.join(dir, name, 'SKILL.md'), '# Skill');
  await fs.writeFile(path.join(target, 'existing'), 'keep');
  assert.deepEqual(await ensureSkills(['existing', 'selected'], target, { cwd: dir }),
    { linked: ['selected'], existing: ['existing'] });
  assert.equal(await fs.readFile(path.join(target, 'existing'), 'utf8'), 'keep');
  assert.equal(await fs.realpath(path.join(target, 'selected')), await fs.realpath(path.join(dir, 'selected')));
  await assert.rejects(ensureSkills(['invalid'], target, { cwd: dir }), /SKILL.md/);
});

test('node CLI atomically adds and edits validated records without losing concurrent additions', async t => {
  const dir = await scratch(t);
  const file = path.join(dir, 'registry.json');
  const spec = path.join(dir, 'spec.json');
  const invoke = (...args) => exec(process.execPath, [cli, 'node', ...args, '--spec', spec], {
    cwd: dir, env: { ...process.env, NODES_CONFIG: file },
  });
  await fs.writeFile(spec, JSON.stringify({ kind: 'local', ramGb: 8, diskGb: 64, concurrency: 1 }));
  await Promise.all([invoke('add', 'pc-a'), invoke('add', 'pc-b')]);
  await assert.rejects(invoke('add', 'pc-a'), /Duplicate node/);
  await fs.writeFile(spec, JSON.stringify({ concurrency: 2, ssh: { host: 'pc.example.com', user: 'agent', port: 22 } }));
  await invoke('edit', 'pc-a');
  const [a, b] = await loadNodes(file);
  assert.equal([a, b].find(node => node.id === 'pc-a').concurrency, 2);
  assert.equal([a, b].find(node => node.id === 'pc-a').ssh.host, 'pc.example.com');
  const before = await fs.readFile(file, 'utf8');
  for (const patch of [{ ramGb: -1 }, { id: 'changed-id' }, { concurrency: 0 }, { role: 'server' }, { ssh: { port: 0 } }]) {
    await assert.rejects(registerNode('edit', 'pc-a', patch, { file }));
  }
  await assert.rejects(registerNode('add', 'invalid id', { kind: 'local' }, { file }), /Invalid node id/);
  await assert.rejects(registerNode('add', 'cloud-a', { url: 'https://user:pass@worker.example.com' }, { file }), /Invalid worker URL/);
  assert.equal(await fs.readFile(file, 'utf8'), before);
});

test('scheduler independently gates selected CLI and allows Auto Fast to use available inference', async () => {
  const makeNode = (id, kind, freeBytes, freeDiskBytes, providers = []) => ({
    id, kind, concurrency: 1, health: async () => ({
      healthy: true, running: 0, freeBytes, freeDiskBytes, capabilities: { clis: ['codex'], providers },
    }),
    dispatch: () => id,
  });
  const cloud = makeNode('cloud-a', 'cloud', 4 * gib, undefined, ['groq']);
  const pc = makeNode('pc-a', 'pc', 3 * gib, 10 * gib);
  const blueprints = { codex };
  assert.equal(await schedule([cloud, pc], { engine: 'codex' }, 'auto', { blueprints }), 'pc-a');
  await assert.rejects(schedule([cloud], { engine: 'codex' }, 'cloud', { blueprints }), /No healthy node/);
  assert.equal(await schedule([cloud, pc], { engine: 'auto', mode: 'fast' }, 'auto', { blueprints }), 'cloud-a');
  assert.equal(await schedule([makeNode('cloud-a', 'cloud', 4 * gib, 10 * gib)],
    { engine: 'codex' }, 'cloud', { blueprints }), 'cloud-a');
});

test('CLI forwards explicit inference through authenticated worker and avoids CLI execution', async t => {
  const dir = await scratch(t);
  const token = 'worker-test';
  let request;
  const server = createWorker({
    token, workspace: dir, detect: async () => [{ name: 'codex' }],
    inferenceProviders: [{ id: 'gateway' }],
    execute: async job => {
      request = job;
      return executeJob(job, dir, {
        detect: async () => assert.fail('Explicit inference cannot select a CLI'),
        inferenceProviders: [{ id: 'gateway', run: async (prompt, tier) => `${tier}: ${prompt}` }],
        ledger: { available: () => true },
      });
    },
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.ok(Number.isFinite((await remoteNode({ id: 'cloud-a', url }).health()).freeDiskBytes));
  const file = path.join(dir, 'nodes.json');
  await fs.writeFile(file, JSON.stringify([{ id: 'cloud-a', kind: 'cloud', url, tokenEnv: 'FIXTURE_WORKER_TOKEN' }]));
  const { stdout } = await exec(process.execPath, [cli, 'run', '--engine', 'inference', '--mode', 'fast', 'Say hello'], {
    cwd: dir, env: { ...process.env, NODES_CONFIG: file, MIN_FREE_RAM_MB: '0', FIXTURE_WORKER_TOKEN: token },
  });
  assert.equal(stdout.trim(), 'fast: Say hello');
  assert.equal(request.engine, 'inference');
});

test('Auto Fast tries the local CLI then fails over across gateway errors in stable order', async t => {
  const dir = await scratch(t);
  const calls = [];
  const holds = [];
  const fetcher = async (url, options) => {
    const provider = new URL(url).hostname;
    calls.push(provider);
    assert.ok(url.endsWith('/chat/completions'));
    assert.equal(options.headers.authorization, 'Bearer fixture');
    assert.equal(JSON.parse(options.body).messages[0].content, 'Say hello');
    if (provider === 'openrouter.ai') return new Response('', { status: 429, headers: { 'retry-after': '5' } });
    if (provider === 'api.groq.com') return new Response('{');
    if (provider === 'api.sambanova.ai') return Response.json({ choices: [{ message: { content: '  ' } }] });
    return Response.json({ choices: [{ message: { content: 'Gateway response' } }] });
  };
  const gateway = (id, baseUrl) => apiProvider({ id, baseUrl, key: 'fixture', fastModel: 'test-model', fetcher });
  const inferenceProviders = [gateway('openrouter'), gateway('groq'), gateway('sambanova'),
    gateway('openai-compatible', 'https://gateway.example/v1/')];
  const result = await executeJob({ prompt: 'Say hello', mode: 'fast' }, dir, {
    detect: async () => [{ name: 'codex', executable: 'fixture' }], blueprints: {},
    run: async () => { calls.push('cli'); return { stdout: '' }; }, inferenceProviders,
    ledger: { available: () => true, cooldown: (...args) => holds.push(args) },
  });
  assert.equal(result, 'Gateway response');
  assert.deepEqual(calls, ['cli', 'openrouter.ai', 'api.groq.com', 'api.sambanova.ai', 'gateway.example']);
  assert.deepEqual(holds, [['openrouter|fast', 5000]]);
  assert.deepEqual(configuredProviders({
    OPENAI_API_KEY: 'x', GROQ_API_KEY: 'x', GROQ_FAST_MODEL: 'model', OLLAMA_MODEL: 'local',
    OPENAI_COMPATIBLE_API_KEY: 'x', OPENAI_COMPATIBLE_FAST_MODEL: 'custom',
  }).map(provider => provider.id), ['openai', 'groq', 'ollama']);
});

test('inference timeouts fail over; malformed Retry-After uses the standard cooldown', async () => {
  const target = 'http://127.0.0.1:1';
  const holds = [];
  const timeout = apiProvider({ id: 'openai-compatible', baseUrl: target,
    key: 'fixture', fastModel: 'test-model', fetcher: async (_, { signal }) => {
      const wake = setTimeout(() => {}, 200);
      try {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      } finally { clearTimeout(wake); }
    } });
  const limited = apiProvider({ id: 'groq', key: 'fixture', fastModel: 'test-model',
    fetcher: async () => new Response(null, { status: 429, headers: { 'retry-after': 'invalid' } }) });
  const answer = await failover([timeout, limited, { id: 'ok', run: async () => 'yes' }], 'Hello', {
    mode: 'fast', timeoutMs: 5, ledger: { available: () => true, cooldown: (...args) => holds.push(args) },
  });
  assert.equal(answer.result, 'yes');
  assert.deepEqual(holds, [['groq', 60_000]]);
});

test('showcase applies share before rounding and totals only displayed eligible costs', () => {
  const cost = { monthly: 20, share: 50 };
  assert.deepEqual(effectiveCost(cost), { inr: 850, usd: 10 });
  assert.deepEqual(totalCost(['active', 'reserve', 'online', 'draining', 'inactive', 'expired', 'retired', 'pending_sign_in']
    .map(state => ({ state, cost }))), { inr: 3400, usd: 40 });
  assert.deepEqual(totalCost([{ state: 'active', cost: { monthly: 0.6 } }, { state: 'active', cost: { monthly: 0.6 } }]),
    { inr: 102, usd: 1 });
  checkShowcase();
});

test('release source contains no private identifiers', async () => {
  const needles = [
    ['fetch', 'Available', 'Models'], ['mkm', '-token', '-mirror'],
    ['mkm', '-antigravity', '-oauth'], ['ni', 'haf'],
    ['agy', '-'], ['Personal ', 'Operating ', 'System'],
    ['civilization.', 'mohammed-km.', 'in'], ['mkm', '-cloud'], ['mkm', '-pc'],
  ].map(pieces => pieces.join('').toLowerCase());
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { stdout } = await exec('git', ['ls-files', '-c', '-o', '--exclude-standard', '-z'], { cwd: root });
  for (const file of new Set(stdout.split('\0').filter(Boolean))) {
    if (/\.(?:png|jpe?g|woff2?)$/i.test(file)) continue;
    const source = (await fs.readFile(path.join(root, file), 'utf8')).toLowerCase();
    assert.doesNotMatch(source, /\bmr\.[a-z]+\.[a-z]+\b|[\w.+-]+@(?:gmail|outlook|yahoo)\.com/i, `Personal identifier in ${file}`);
    for (const needle of needles) assert.equal(source.includes(needle), false, `Private string in ${file}`);
  }
});

test('an HTTP-date Retry-After is converted to a provider cooldown', async () => {
  const expiry = new Date(Date.now() + 40_000).toUTCString();
  const provider = apiProvider({ id: 'sambanova', key: 'fixture', fastModel: 'test-model',
    fetcher: async () => new Response(null, { status: 503, headers: { 'Retry-After': expiry } }) });
  await assert.rejects(provider.run('Hello', 'fast'), error => error.status === 503 &&
    error.retryAfterMs >= 38_000 && error.retryAfterMs <= 40_000);
});
