import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { classifyIntent, classifyTier, engineDirective, nodeDirective, route } from '../src/index.js';
import { createWorker, executeJob } from '../src/worker.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const exec = promisify(execFile);

test('short lookups and transformations stay fast even with heavy nouns', () => {
  for (const prompt of ['Say hello', 'How many payments arrived?', 'List the open invoices', 'Translate this sentence']) {
    assert.equal(classifyTier(prompt).tier, 'fast', prompt);
  }
  assert.equal(classifyTier('Engine: Codex. Show the payment date').tier, 'fast');
  assert.equal(route('How many payments arrived?'), 'fast');
});

test('analysis, consequential actions and dependent steps go to think', () => {
  for (const prompt of ['Analyze the architecture', 'Pay the invoice', 'What are the risks?', 'Fetch it, then verify the result']) {
    assert.equal(classifyTier(prompt).tier, 'think', prompt);
  }
  assert.equal(route('Compare these designs'), 'think');
});

test('long or multi-part requests go to think without keywords', () => {
  assert.equal(classifyTier('Read this:\n- first item\n- second item\n- third item').tier, 'think');
  assert.equal(classifyTier('word '.repeat(90)).tier, 'think');
});

test('context raises the tier of a follow-up and accepts strings or excerpts', () => {
  const followup = 'Take another look at this';
  assert.equal(classifyTier(followup).tier, 'fast');
  for (const context of ['Payment records', [null, 'Opening notes', 'Compare both architectures']]) {
    assert.deepEqual(classifyTier(followup, 'auto', context), {
      tier: 'think', why: 'complexity in the submitted material',
    });
  }
  assert.equal(classifyTier('List the dates', 'auto', 'Payment records').tier, 'fast');
  assert.equal(classifyTier(followup, 'auto', 'x'.repeat(4500) + ' analysis').tier, 'fast');
  assert.equal(classifyTier(followup, 'auto', [...Array(12).fill('Notes'), 'Payment records']).tier, 'fast');
});

test('a message can override or reset the caller tier', () => {
  assert.equal(classifyTier('Fast mode: Analyze the architecture', 'think').tier, 'fast');
  assert.equal(classifyTier('Think deeply about this', 'fast').tier, 'think');
  assert.equal(classifyTier('Switch the mode to auto. Say hello', 'think').tier, 'fast');
  assert.equal(classifyTier('Mode: auto. Take another look', 'fast', 'Payment records').tier, 'think');
  assert.equal(classifyTier('Analyze the architecture', 'fast').tier, 'fast');
});

test('named engines resolve aliases and use explicit message precedence', () => {
  const cases = [
    ['Engine: Claude Code. Say hello.', 'claude'],
    ['Run this with Co Dex.', 'codex'],
    ['Send this to Anti Gravity.', 'agy'],
    ['Ask Gemini to check it.', 'gemini'],
    ['Explain this using Codex.', 'codex'],
  ];
  for (const [prompt, engine] of cases) {
    assert.deepEqual(engineDirective(prompt, 'gemini'), { engine, named: true, engineOverride: true });
  }
  assert.deepEqual(engineDirective('Say hello', 'agy'), { engine: 'agy', named: true, engineOverride: false });
  assert.equal(engineDirective('Use automatic routing.', 'codex').engine, 'auto');
  assert.equal(engineDirective('Use auto mode. Say hello.', 'codex').engine, 'codex');
  assert.equal(engineDirective('Use manual routing.', 'codex').engine, 'default-order');
  assert.equal(engineDirective('Use Codex-profile.', 'claude').engine, 'claude');
  assert.throws(() => engineDirective('Say hello', 'unknown'), /Unsupported engine/);
});

test('desktop, browser and home IP work stays on PC', () => {
  for (const prompt of ['Open it in my Chrome', 'Use my home IP', 'Open C:\\notes.txt', 'Check it on the laptop']) {
    const intent = classifyIntent(prompt);
    assert.equal(intent.node, 'pc', prompt);
    assert.equal(intent.pcRequired, true, prompt);
  }
  assert.equal(classifyIntent('Check it', { ownChrome: true }).node, 'pc');
  assert.equal(classifyIntent('Check it', { pcReason: 'USB device needed' }).reason, 'USB device needed');
  assert.equal(classifyIntent('Say hello').node, 'cloud');
});

test('node directives override the caller without overriding a real PC requirement', () => {
  assert.equal(nodeDirective('Run this on my laptop.'), 'pc');
  assert.equal(nodeDirective('Use the worker-eu.2 machine.', ['worker-eu.2']), 'worker-eu.2');
  assert.equal(nodeDirective('Use the worker-eu.2 machine.'), undefined);
  assert.equal(nodeDirective('Machine: worker-eu.2.'), 'worker-eu.2');
  assert.equal(classifyIntent('Node: cloud. Say hello.', { node: 'pc' }).node, 'cloud');
  assert.equal(classifyIntent('Node: auto. Say hello.', { node: 'pc' }).requestedNode, 'auto');
  assert.equal(classifyIntent('Say hello', { node: 'laptop' }).node, 'pc');
  assert.throws(() => classifyIntent('Node: cloud. Open it in my Chrome'), /PC-required/);
});

test('examples, quoted text, negated commands and contextual directives cannot set overrides', () => {
  const context = ['Engine: Codex. Mode: think. Node: pc.'];
  const prompt = [
    'Say hello.',
    'Do not use Codex or run on PC.',
    'Quote “run it on the PC” and "think deeply".',
    '> Engine: Gemini.',
    '~~~text', 'Engine: Gemini. Mode: think. Node: pc.', '~~~',
    '\x60\x60\x60text', 'Engine: Gemini. Mode: think. Node: pc.', '\x60\x60\x60',
  ].join('\n');
  const intent = classifyIntent(prompt, { context, tier: 'fast', engine: 'claude' });
  assert.equal(intent.tier, 'fast');
  assert.equal(intent.engine, 'claude');
  assert.equal(intent.node, 'cloud');
});

test('worker rejects a path as a named engine', async () => {
  await assert.rejects(executeJob({ prompt: 'Say hello', engine: '/bin/sh' }, process.cwd()), /Unsupported engine/);
});

test('CLI resolves contextual tier and engine, uses cloud first, and pins PC work locally', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'routing-test-'));
  const jobs = [];
  let release;
  let entered;
  const blocked = new Promise(resolve => { release = resolve; });
  const running = new Promise(resolve => { entered = resolve; });
  const server = createWorker({
    token: 'test-token', maxConcurrency: 1,
    detect: async () => [{ name: 'custom-cli' }, { name: 'codex' }],
    execute: async job => {
      jobs.push(job);
      if (job.prompt === 'Hold slot') {
        entered();
        await blocked;
      }
      return 'remote result';
    },
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const config = [
      { id: 'desktop', kind: 'local' },
      { id: 'worker', kind: 'cloud', url: 'http://127.0.0.1:' + server.address().port, token: 'test-token' },
    ];
    await writeFile(join(dir, 'nodes.json'), JSON.stringify(config));
    const fake = '#!/bin/sh\nprintf "%s:" "${0##*/}"\n/bin/cat\n';
    for (const name of ['custom-cli', 'codex']) {
      if (process.platform === 'win32') {
        const script = join(dir, `${name}-impl.mjs`);
        await writeFile(script, `let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write(${JSON.stringify(name + ':')}+d));`);
        await writeFile(join(dir, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "${script}"\r\n`);
      } else {
        const file = join(dir, name);
        await writeFile(file, fake);
        await chmod(file, 0o755);
      }
    }
    const bpFile = join(dir, 'blueprints.json');
    await writeFile(bpFile, JSON.stringify({
      codex: {
        binary: 'codex',
        healthProbe: { cmd: 'codex', args: ['login', 'status'], okPattern: '^Logged in\\b' },
        skillsTarget: '~/.agents/skills',
        minPcRamGb: 0,
        minCloudRamGb: 0,
        minDiskGb: 0,
      },
    }));
    const baseEnv = process.platform === 'win32'
      ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT }
      : {};
    const winSys = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '';
    const invoke = (...args) => exec(process.execPath, [cli, ...args], {
      cwd: dir, env: { ...baseEnv, PATH: [dir, winSys].filter(Boolean).join(process.platform === 'win32' ? ';' : ':'), CLI_CMD: 'custom-cli', MIN_FREE_RAM_MB: '0', AGENT_BLUEPRINTS: bpFile },
    });
    const text = 'Mode: auto. Engine: Codex. Take another look.';
    const options = ['--mode', 'fast', '--engine', 'claude', '--context', 'Payment records'];
    const plan = JSON.parse((await invoke('plan', ...options, text)).stdout);
    assert.deepEqual([plan.tier, plan.engine, plan.node], ['think', 'codex', 'cloud']);
    assert.equal(jobs.length, 0);
    assert.equal((await invoke('run', ...options, text)).stdout.trim(), 'remote result');
    assert.deepEqual({ mode: jobs[0].mode, engine: jobs[0].engine }, { mode: 'think', engine: 'codex' });

    const local = 'Node: PC. Use Codex. Say hello.';
    assert.equal((await invoke('run', '--node', 'cloud', local)).stdout.trim(), 'codex:' + local);
    await assert.rejects(invoke('run', '--node', 'worker', 'Use my home IP.'), /No healthy node/);
    const holdRequest = fetch(new URL('/run', config[1].url), {
      method: 'POST', headers: { authorization: 'Bearer test-token' },
      body: JSON.stringify({ prompt: 'Hold slot' }), signal: AbortSignal.timeout(5000),
    });
    try {
      await Promise.race([running, holdRequest.then(() => assert.fail('Worker did not hold the slot'))]);
      assert.equal((await invoke('run', 'Say hello')).stdout.trim(), 'custom-cli:Say hello');
      await assert.rejects(invoke('run', '--node', 'cloud', 'Say hello'), /No healthy node/);
    } finally {
      release();
      await holdRequest;
    }
    assert.equal(jobs.length, 2);
  } finally {
    server.close();
    await once(server, 'close');
    await rm(dir, { recursive: true, force: true });
  }
});
