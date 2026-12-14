import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  answerFast,
  auditExecutionTrail,
  classifyIntent,
  classifyLane,
  formatTrailAudit,
  localModelOffload,
  resolveTier0,
  schedule,
  shouldOffloadToLocal,
} from '../src/index.js';

const CLI_PATH = path.resolve('src/cli.js');

test('Tier-0 deterministic fast-answer resolves read-only lookups with zero tokens and skips mutations', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tier0-test-'));
  try {
    await fs.mkdir(path.join(dir, 'queue'), { recursive: true });
    await fs.writeFile(path.join(dir, 'health.json'), JSON.stringify({ status: 'ok', lastSync: '2026-12-06T08:00:00Z' }));
    await fs.writeFile(path.join(dir, 'queue', 'queue.json'), JSON.stringify([
      { id: '1', status: 'running' },
      { id: '2', status: 'pending' },
    ]));
    await fs.writeFile(path.join(dir, 'trail.jsonl'), [
      JSON.stringify({ timestamp: '2026-12-06T07:55:00Z', actor: 'codex', project: 'app', outcome: 'Ran unit tests' }),
      JSON.stringify({ timestamp: '2026-12-06T08:00:00Z', actor: 'claude', project: 'app', outcome: 'Merged release PR' }),
    ].join('\n'));
    await fs.writeFile(path.join(dir, 'todos.json'), JSON.stringify({
      todo: ['review quarterly roadmap', 'update release notes'],
      shopping: ['coffee beans', 'oat milk'],
    }));

    const health = await resolveTier0('Check sync health', { dataDir: dir });
    assert.equal(health.tier, 0);
    assert.equal(health.tokensUsed, 0);
    assert.match(health.answer, /Status: ok/);

    const tasks = await resolveTier0('Show active tasks in the queue', { dataDir: dir });
    assert.equal(tasks.tier, 0);
    assert.match(tasks.answer, /1 running, 1 pending/);

    const events = await resolveTier0('Show recent events in trail', { dataDir: dir });
    assert.equal(events.tier, 0);
    assert.match(events.answer, /Merged release PR/);

    const shopping = await resolveTier0('Show shopping list', { dataDir: dir });
    assert.equal(shopping.tier, 0);
    assert.equal(shopping.source, 'todos:shopping');
    assert.match(shopping.answer, /coffee beans/);

    // Mutating or diagnostic queries must not be answered by Tier-0
    assert.equal(await resolveTier0('Add milk to shopping list', { dataDir: dir }), null);
    assert.equal(await resolveTier0('Fix why sync health failed', { dataDir: dir }), null);

    // Custom handler support
    const custom = await resolveTier0('ping custom status', {
      handlers: [{ name: 'ping', match: q => q.includes('ping'), run: () => 'pong' }],
    });
    assert.equal(custom.tier, 0);
    assert.equal(custom.answer, 'pong');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Tier-1 local open-weight model offload handles self-contained text and blocks high-stakes or code tasks', async () => {
  assert.equal(shouldOffloadToLocal('Summarize this meeting transcript into 5 bullets').eligible, true);
  assert.equal(shouldOffloadToLocal('Classify these support tickets by topic').eligible, true);
  assert.equal(shouldOffloadToLocal('Draft an outreach email to the hiring manager').eligible, false);
  assert.equal(shouldOffloadToLocal('Refactor the authentication middleware and run unit tests').eligible, false);

  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'Bullet 1. Bullet 2.' } }] }),
    };
  };

  const offloaded = await answerFast('Summarize this changelog into 2 bullets', {
    allowLocalModel: true,
    localModelOptions: { baseUrl: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen3:8b', fetchImpl: fakeFetch },
  });
  assert.equal(offloaded.tier, 1);
  assert.equal(offloaded.via, 'local-open-weight');
  assert.equal(offloaded.answer, 'Bullet 1. Bullet 2.');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, 'qwen3:8b');

  // High-stakes writing escalates instead of calling the local model
  const escalated = await answerFast('Draft an outreach pitch for a client', {
    allowLocalModel: true,
    localModelOptions: { fetchImpl: fakeFetch },
  });
  assert.equal(escalated.tier, 'escalate');
  assert.equal(calls.length, 1);

  // Direct localModelOffload rejects on HTTP error
  await assert.rejects(
    localModelOffload('Classify this note', {
      fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    }),
    /HTTP 503/,
  );
});

test('Light-lane vs heavy-lane load separation lets light tasks run during heavy load spikes', async () => {
  const lightIntent = classifyIntent('Show the latest release number');
  assert.equal(lightIntent.lane, 'light');

  const heavyCode = classifyIntent('Refactor the retry scheduler and add unit tests');
  assert.equal(heavyCode.lane, 'heavy');

  const heavyBrowser = classifyIntent('Open my signed-in Chrome portal and check the receipt');
  assert.equal(heavyBrowser.lane, 'heavy');

  assert.equal(classifyLane('Summarize this note', { tier: 'fast', capability: 'general', pcRequired: false }).lane, 'light');
  assert.equal(classifyLane('Debug this script', { tier: 'fast', capability: 'code_heavy', pcRequired: false }).lane, 'heavy');

  // Cloud load 12.5 exceeds heavy cap (10) but stays under light cap (16)
  const nodes = [
    {
      id: 'cloud-1',
      kind: 'cloud',
      concurrency: 4,
      heavyLoadCap: 10,
      lightLoadCap: 16,
      health: async () => ({ healthy: true, freeBytes: 4e9, running: 1, loadAvg1m: 12.5 }),
      dispatch: async job => `cloud:${job.lane}`,
    },
    {
      id: 'pc-1',
      kind: 'pc',
      concurrency: 2,
      heavyLoadCap: 10,
      lightLoadCap: 16,
      health: async () => ({ healthy: true, freeBytes: 4e9, running: 0, loadAvg1m: 1.5 }),
      dispatch: async job => `pc:${job.lane}`,
    },
  ];

  // Light task stays on cloud even at load 12.5
  assert.equal(await schedule(nodes, { lane: 'light', ramBytes: 1e6 }), 'cloud:light');

  // Heavy task overflows to PC because cloud load 12.5 > heavyLoadCap 10
  assert.equal(await schedule(nodes, { lane: 'heavy', ramBytes: 1e6 }), 'pc:heavy');

  // When cloud exceeds even lightLoadCap (18 > 16), light task also overflows to PC
  nodes[0].health = async () => ({ healthy: true, freeBytes: 4e9, running: 1, loadAvg1m: 18.0 });
  assert.equal(await schedule(nodes, { lane: 'light', ramBytes: 1e6 }), 'pc:light');
});

test('7-day execution-trail loop auditor groups repeated agent loops and counts load-holds', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trail-audit-'));
  try {
    const now = Date.now();
    const recent = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const stale = new Date(now - 16 * 24 * 60 * 60 * 1000).toISOString();
    const trailFile = path.join(dir, 'trail.jsonl');
    const rows = [
      { timestamp: recent, actor: 'codex', project: 'billing', outcome: 'Exported monthly invoice totals for client' },
      { timestamp: recent, actor: 'claude', project: 'billing', outcome: 'Exported monthly invoice totals for archive' },
      { timestamp: recent, actor: 'codex', project: 'billing', outcome: 'Exported monthly invoice totals again' },
      { timestamp: recent, actor: 'gemini', project: 'ops', outcome: 'Checked weekly backup heartbeat status' },
      { timestamp: recent, actor: 'gemini', project: 'ops', outcome: 'Checked weekly backup heartbeat log' },
      { timestamp: recent, actor: 'queue', project: 'queue', outcome: 'job abc held in the queue: high server load (15, cap 10)' },
      { timestamp: recent, actor: 'queue', project: 'queue', outcome: 'job def held in the queue: high server load (14, cap 10)' },
      // Older than 7 days: must be ignored
      { timestamp: stale, actor: 'codex', project: 'legacy', outcome: 'Repeated stale migration check loop' },
      { timestamp: stale, actor: 'codex', project: 'legacy', outcome: 'Repeated stale migration check loop' },
      { timestamp: stale, actor: 'codex', project: 'legacy', outcome: 'Repeated stale migration check loop' },
    ];
    await fs.writeFile(trailFile, rows.map(r => JSON.stringify(r)).join('\n') + '\nnot-valid-json\n');

    const report = await auditExecutionTrail([trailFile], { days: 7, now });
    assert.equal(report.totalEvents, 7);
    assert.equal(report.queueLoadHolds, 2);
    assert.equal(report.repeatedPatterns.length, 2);
    assert.equal(report.repeatedPatterns[0].pattern, 'billing :: exported monthly invoice totals');
    assert.equal(report.repeatedPatterns[0].count, 3);
    assert.equal(report.repeatedPatterns[0].promote, true);
    assert.equal(report.repeatedPatterns[1].count, 2);
    assert.equal(report.repeatedPatterns[1].promote, false);

    const md = formatTrailAudit(report);
    assert.match(md, /billing :: exported monthly invoice totals \(3x in 7d\)/);
    assert.match(md, /Queue load-holds: 2 in 7d/);

    // CLI integration for `fast` and `audit`
    await fs.writeFile(path.join(dir, 'health.json'), JSON.stringify({ status: 'ok', lastSync: '2026-12-06T11:55:00Z' }));
    const fastOut = JSON.parse(execFileSync(process.execPath, [CLI_PATH, 'fast', '--data-dir', dir, 'Check sync health'], { encoding: 'utf8' }));
    assert.equal(fastOut.tier, 0);
    assert.equal(fastOut.tokensUsed, 0);

    const auditOut = JSON.parse(execFileSync(process.execPath, [CLI_PATH, 'audit', '--trail', trailFile, '--days', '7'], { encoding: 'utf8' }));
    assert.equal(auditOut.queueLoadHolds, 2);
    assert.equal(auditOut.repeatedPatterns[0].count, 3);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
