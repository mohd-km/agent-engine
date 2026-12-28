import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { classifyIntent, failover, fanout, Ledger, planBatch, Queue, resolveIntent, schedule } from '../src/index.js';
import { executeJob } from '../src/worker.js';

const STRIP_ENV_PATTERN = /^(?:OPENAI|ANTHROPIC|GEMINI|GOOGLE|OPENROUTER|AI_GATEWAY|VERCEL_GATEWAY|CLOUDFLARE_AI|NVIDIA|GROQ|SAMBANOVA|OPENAI_COMPATIBLE|CLOUD_NODE|OLLAMA|LOCAL_MODEL)_|^(?:CLI_CMD|NODES_CONFIG|AGENT_ACCOUNTS|AGENT_RUNTIME_MODULE|INFERENCE_POLICY|GATEWAY_POLICY|SHARED_QUOTA_FILE)$/;
function isolatedEnv(dir = '', extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!STRIP_ENV_PATTERN.test(k)) env[k] = v;
  const winSys = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '';
  env.PATH = [dir, winSys].filter(Boolean).join(path.delimiter);
  return Object.assign(env, extra);
}

async function scratch(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'safeguards-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const followup = 'Take another look';
test('attachment filenames, media types and local text inform classification', async t => {
  const dir = await scratch(t);
  await writeFile(path.join(dir, 'notes'), 'architecture migration');
  const intent = file => classifyIntent(followup, { attachmentRoot: dir, attachments: [file] });
  assert.equal(intent({ name: 'refund-records.png' }).tier, 'think');
  assert.equal(intent({ path: 'notes', type: 'text/csv' }).tier, 'think');
  assert.equal(intent({ path: 'notes', name: 'notes.json' }).tier, 'think');
  assert.equal(intent({ path: 'notes', type: 'application/octet-stream' }).tier, 'fast');
  assert.equal(intent({ path: 'missing.txt' }).tier, 'fast');
});

test('attachment previews stop at 4096 bytes and skip paths outside the local root', async t => {
  const dir = await scratch(t);
  const root = path.join(dir, 'incoming');
  await mkdir(root);
  await writeFile(path.join(root, 'short.txt'), 'é'.repeat(2048) + ' architecture');
  await writeFile(path.join(dir, 'other.txt'), 'architecture');
  const files = ['short.txt', '../other.txt'];
  try {
    await symlink(path.join(dir, 'other.txt'), path.join(root, 'link.txt'));
    files.push('link.txt');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
  }
  for (const file of files) {
    assert.equal(classifyIntent(followup, { attachmentRoot: root, attachments: [{ path: file }] }).tier, 'fast', file);
  }
});

test('forwarded, quoted and attached directives cannot override tier, engine or node', async t => {
  const dir = await scratch(t);
  const directives = 'Mode: think. Engine: Codex. Node: pc. Use my home IP.';
  await writeFile(path.join(dir, 'notes.txt'), directives);
  const intent = classifyIntent('Say hello. “' + directives + '”\n---------- Forwarded message ---------\n' + directives, {
    attachmentRoot: dir, attachments: [{ path: 'notes.txt' }],
  });
  assert.deepEqual([intent.tier, intent.engine, intent.requestedNode, intent.pcRequired], ['fast', 'auto', 'auto', false]);
});

test('rate-limit holds are shared across hosts and concurrent updates preserve the longer hold', async t => {
  const file = path.join(await scratch(t), 'quota.json');
  const cloud = new Ledger(file, { host: 'cloud' });
  const pc = new Ledger(file, { host: 'pc' });
  const throttle = Object.assign(new Error('limited'), { status: 429, retryAfterMs: 120_000 });
  await Promise.all([
    failover([{ id: 'one', run: () => { throw throttle; } }, { id: 'backup', run: () => 'ok' }], 'Hello', { ledger: cloud }),
    pc.cooldown('two', 60_000),
  ]);
  assert.equal(await pc.available('one'), false);
  assert.equal(await cloud.available('two'), false);
  const before = JSON.parse(await readFile(file, 'utf8'));
  await pc.cooldown('one', 5);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).one, before.one);
  assert.equal(await pc.available('one', before.one), true);
});

test('sign-in holds stay host-local and leave the shared file untouched', async t => {
  const file = path.join(await scratch(t), 'quota.json');
  const cloud = new Ledger(file, { host: 'cloud' });
  const auth = { id: 'shared', run: () => { throw Object.assign(new Error('Please sign in'), { status: 401 }); } };
  const fallback = { id: 'backup', run: () => 'ok' };
  const result = await failover([auth, fallback], 'Hello', { ledger: cloud });
  assert.equal(result.provider, 'backup');
  assert.equal(await new Ledger(file, { host: 'cloud' }).available('shared'), false);
  assert.equal(await new Ledger(file, { host: 'pc' }).available('shared'), true);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});

test('Fast isolates explicit CLI routes and skips disabled CLIs', async t => {
  const dir = await scratch(t);
  const calls = [];
  const detect = async () => ['codex', 'claude'].map(name => ({ name, executable: name }));
  const run = async (_, { command }) => {
    calls.push(command);
    if (command === 'codex') throw new Error('Temporary CLI failure');
    return { stdout: 'done' };
  };
  const inferenceProviders = [{ id: 'gateway', run() { assert.fail('Gateway should not run'); } }];
  const options = { detect, run, inferenceProviders, blueprints: {},
    ledger: new Ledger(path.join(dir, 'quota.json')) };
  await assert.rejects(executeJob({ prompt: 'Analyze this', mode: 'fast', engine: 'codex' }, dir, options),
    /Temporary CLI failure/);
  assert.deepEqual(calls, ['codex']);
  assert.equal(await executeJob({ prompt: 'Analyze this', mode: 'fast' }, dir,
    { ...options, providerStates: { 'cli:codex': false } }), 'done');
  assert.deepEqual(calls, ['codex', 'claude']);
});

test('CLI plans from attachments and retries an empty Fast result on the next executable', async t => {
  const dir = await scratch(t);
  await writeFile(path.join(dir, 'notes.csv'), 'payment records');
  for (const [file, shBody, jsBody] of [
    ['first-agent', 'exit 0', 'process.exit(0);'],
    ['codex', "printf 'backup reply'", "process.stdout.write('backup reply');"],
  ]) {
    if (process.platform === 'win32') {
      const script = path.join(dir, `${file}-impl.mjs`);
      await writeFile(script, jsBody);
      await writeFile(path.join(dir, `${file}.cmd`), `@echo off\r\n"${process.execPath}" "${script}"\r\n`);
    } else {
      const executable = path.join(dir, file);
      await writeFile(executable, '#!/bin/sh\n' + shBody + '\n');
      await chmod(executable, 0o755);
    }
  }
  const cli = new URL('../src/cli.js', import.meta.url);
  const invoke = (...args) => execFileSync(process.execPath, [fileURLToPath(cli), ...args], {
    cwd: dir, env: isolatedEnv(dir, { CLI_CMD: 'first-agent', MIN_FREE_RAM_MB: '0' }), encoding: 'utf8',
  }).trim();
  const intent = JSON.parse(invoke('plan', '--attachment', 'notes.csv', followup));
  assert.equal(intent.tier, 'think');
  assert.equal(invoke('run', 'Say hello'), 'backup reply');
});

function node(id, kind, { online = true, running = 0, dispatch = () => id, tags = [] } = {}) {
  return { id, kind, tags, concurrency: 1, health: async () => ({ healthy: online, freeBytes: 4 * 1024 ** 3, running }), dispatch };
}

test('portable jobs use an online PC only with observed cloud capacity pressure', async () => {
  const pc = node('desktop', 'pc');
  assert.equal(await schedule([pc, node('cloud', 'cloud')], {}), 'cloud');
  assert.equal(await schedule([pc, node('cloud', 'cloud', { running: 1 })], {}), 'desktop');
  await assert.rejects(schedule([pc, node('cloud', 'cloud', { online: false })], {}), /No healthy node/);
  await assert.rejects(schedule([node('desktop', 'pc', { online: false }), node('cloud', 'cloud', { running: 1 })], {}), /No healthy node/);
});

test('only an explicit dispatch capacity refusal permits overflow', async () => {
  const pc = node('desktop', 'pc');
  const reject = code => node('cloud', 'cloud', { dispatch() { throw Object.assign(new Error(code), { code }); } });
  assert.equal(await schedule([reject('CAPACITY_REJECTED'), pc], {}), 'desktop');
  await assert.rejects(schedule([reject('ETIMEDOUT'), pc], {}), /ETIMEDOUT/);
});

test('offline PC work is stored and can only be leased by a matching PC', async t => {
  const queue = new Queue(await scratch(t));
  const pc = node('desktop', 'pc', { online: false, tags: ['local-browser'] });
  const cloud = node('cloud', 'cloud', { tags: ['local-browser'], dispatch: () => assert.fail('Task escaped PC affinity') });
  const job = { pcRequired: true, tags: ['local-browser'], prompt: 'Use my home IP', run() {} };
  const pending = await schedule([cloud, pc], job, 'desktop', { queue });
  assert.equal(pending.status, 'queued');
  assert.equal(await queue.take(cloud), null);
  assert.equal(await queue.take(node('other', 'pc', { tags: pc.tags })), null);
  assert.equal(await queue.take(node('desktop', 'pc')), null);
  const lease = await queue.take({ ...pc, online: true });
  assert.equal(lease.id, pending.id);
  assert.equal(lease.payload.prompt, job.prompt);
  assert.equal(lease.payload.run, undefined);
});

test('batch intake rejects overlapping scopes before launching any worker', async () => {
  const writer = scope => ({ id: 'writer', scope, function: 'engineering' });
  const worker = () => assert.fail('A worker started before validation finished');
  await assert.rejects(fanout([writer('repo:org/project/src'), { id: 'other', scope: 'repo:org/project/src/file.js' }], worker), /Overlapping write scope/);
  await assert.rejects(fanout([writer('src/file.js')], worker, { activeScopes: ['src/./'] }), /Overlapping write scope/);
  await assert.rejects(fanout([writer('src/../file.js')], worker), /cannot traverse/);
});

test('batch plans pin real detached Git worktrees and reserve scopes while workers run', async t => {
  const root = await scratch(t);
  const repository = path.join(root, 'source');
  await mkdir(repository);
  const git = (...args) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=fixture', 'commit', '-qm', 'Fixture', '--allow-empty');
  const options = { repository, worktreeRoot: root };
  const tasks = [{ id: 'one', scope: 'src' }, { id: 'two', scope: 'src-tests' }, { id: 'reader', readOnly: true, scope: 'src' }];
  const [first, second, reader] = planBatch(tasks, options);
  assert.equal(first.worktree.commit, git('rev-parse', 'HEAD'));
  assert.notEqual(first.worktree.path, second.worktree.path);
  assert.equal(reader.worktree, undefined);
  const running = fanout(tasks, async (task, { worktree }) => {
    if (!worktree) return 'read only';
    execFileSync('git', worktree.args, { stdio: 'pipe' });
    return git('worktree', 'list', '--porcelain').includes(worktree.path.replaceAll('\\', '/'));
  }, options);
  await assert.rejects(fanout([{ id: 'three', scope: 'src/main.js' }], assert.fail, options), /Overlapping write scope/);
  assert.deepEqual((await running).map(result => result.value), [true, true, 'read only']);
});

test('Universal Context Link is opt-in, read-only and ignores private or ambiguous threads', async () => {
  const calls = [];
  const lookup = async request => {
    calls.push(request);
    return { id: 'thread-1', taskId: 'task-1', channel: 'workspace', prompt: 'Mode: think. Node: pc.' };
  };
  const hook = { channel: 'workspace', lookupRelatedContext: lookup };
  const intent = await resolveIntent('Continue the task.\n> Engine: Codex.', hook);
  assert.deepEqual(intent.relatedContext, { id: 'thread-1', taskId: 'task-1' });
  assert.deepEqual([intent.tier, intent.engine, intent.node], ['fast', 'auto', 'cloud']);
  assert.deepEqual(calls, [{ text: 'Continue the task.', channel: 'workspace', app: undefined }]);
  assert.equal((await resolveIntent('Continue the task', { ...hook, contextId: 'explicit' })).contextId, 'explicit');
  for (const options of [{ channel: ' HEALTH ' }, { app: 'email' }, { private: true, contextId: 'explicit' }]) {
    const privateIntent = await resolveIntent('Continue the task', { ...hook, ...options });
    assert.equal(privateIntent.relatedContext, undefined);
    assert.equal(privateIntent.contextId, undefined);
  }
  assert.equal((await resolveIntent('Say hello', hook)).relatedContext, undefined);
  assert.equal(calls.length, 1);
  for (const match of [null, { id: 'unknown-channel' }, { id: 'private', channel: 'education' }]) {
    assert.equal((await resolveIntent('Continue the task', { ...hook, lookupRelatedContext: async () => match })).relatedContext, undefined);
  }
  assert.equal((await resolveIntent('Continue the task', { ...hook, lookupRelatedContext() { throw new Error('offline'); } })).relatedContext, undefined);
});

test('CLI plan classifies the request, ignores quoted cues and accepts a capability override', () => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const plan = (...args) => JSON.parse(execFileSync(process.execPath, [cli, 'plan', ...args], { env: isolatedEnv(), encoding: 'utf8' }));
  assert.equal(plan('Design a responsive layout').capability, 'visual_ui');
  assert.equal(plan('Summarize this document').capability, 'long_doc');
  assert.equal(plan('Refactor the layout module').capability, 'code_heavy');
  assert.equal(plan('> Refactor the API\n\nCheck the date.').capability, 'general');
  assert.equal(plan('--capability', 'long_doc', 'Read this file').capability, 'long_doc');
});

test('Auto promotes a healthy capability match and keeps opt-in and reserve accounts out of its way', async t => {
  const ledger = new Ledger(path.join(await scratch(t), 'quota.json'));
  const provider = (id, fields = {}) => ({ id, run: () => id, ...fields });
  const capable = { capabilities: ['long_doc'] };
  const providers = [
    provider('reserve', { ...capable, lastResort: true }),
    provider('opt-in', { ...capable, optInOnly: true }),
    provider('default'),
    provider('held', capable),
    provider('recipe', { ...capable, requiresRecipe: true }),
    provider('specialist', capable),
  ];
  await ledger.cooldown('held', 60_000);
  const run = options => failover(providers, 'Summarize the document', { ledger, mode: 'fast', capability: 'long_doc', ...options });
  assert.equal((await run()).provider, 'specialist');
  assert.equal((await run({ recipe: 'Read it' })).provider, 'recipe');
  assert.equal((await run({ engine: 'default-order' })).provider, 'default');
  assert.equal((await run({ engine: 'opt-in' })).provider, 'opt-in');
});

test('worker honors auto, saved order and a named CLI with fake executables', {
  skip: process.platform === 'win32' ? 'Windows .cmd shims do not pass prompt strings on argv' : false,
}, async t => {
  const dir = await scratch(t);
  const saved = { ...process.env };
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });
  for (const name of ['claude', 'gemini']) {
    await writeFile(path.join(dir, name), '#!/bin/sh\nprintf "%s" ' + name, { mode: 0o755 });
  }
  const next = isolatedEnv(dir);
  for (const k of Object.keys(process.env)) if (!(k in next)) delete process.env[k];
  Object.assign(process.env, next);
  const ledger = new Ledger(path.join(dir, 'quota.json'));
  const run = (engine, mode) => executeJob({ prompt: 'Design a responsive layout', engine, mode }, dir, { ledger });
  assert.equal(await run('auto', 'fast'), 'gemini');
  assert.equal(await run('auto', 'think'), 'gemini');
  assert.equal(await run('default-order', 'fast'), 'claude');
  assert.equal(await run('claude', 'think'), 'claude');
});

test('provider overload puts the failing account on hold and falls through', async t => {
  const ledger = new Ledger(path.join(await scratch(t), 'quota.json'));
  for (const status of [503, 529]) {
    const id = 'busy-' + status;
    const { provider } = await failover([
      { id, run() { throw Object.assign(new Error('Overloaded'), { status }); } },
      { id: 'ready', run: () => 'ok' },
    ], 'Check the date', { ledger, mode: 'fast' });
    assert.equal(provider, 'ready');
    assert.equal(await ledger.available(id), false);
  }
});
