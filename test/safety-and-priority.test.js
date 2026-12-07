import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  canAdmitPriorityJob,
  checkPreTool,
  checkProvenance,
  checkReplyClaims,
  dedupePromptBlocks,
  loadScarVetoes,
  resolveTier0,
  scorePriority,
  sortQueueByPriority,
  tagProvenance,
  verifyFiles,
} from '../src/index.js';

test('steward PreToolUse hook fails closed, blocks destructive commands, and compiles scar vetoes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'engine-steward-'));
  try {
    const scarsFile = path.join(tmp, 'scars.jsonl');
    await fs.writeFile(
      scarsFile,
      [
        JSON.stringify({ id: 'scar-001', rule: 'never drop prod db', veto_regex: '\\bdropdb\\s+--force\\b' }),
        JSON.stringify({ id: 'scar-bad', rule: 'broken regex', veto_regex: '[unclosed' }),
      ].join('\n') + '\n',
      'utf8',
    );

    const vetoes = loadScarVetoes(scarsFile);
    assert.equal(vetoes.length, 1);
    assert.equal(vetoes[0].id, 'scar-001');

    assert.equal(checkPreTool(null).decision, 'deny');
    assert.equal(checkPreTool({ command: 'rm -rf /' }).decision, 'deny');
    assert.equal(checkPreTool({ command: 'git push origin main --force' }).decision, 'deny');
    assert.equal(checkPreTool({ command: 'git push origin main' }).decision, 'deny');
    assert.equal(checkPreTool({ tool_name: 'Bash', tool_input: { command: 'pkill -f node' } }).hookSpecificOutput.permissionDecision, 'deny');

    const agyDeny = checkPreTool({
      hookEventName: 'PreToolUse',
      conversationId: 'conv-1',
      toolCall: { args: { CommandLine: 'dropdb --force prod' } },
    }, { scarsPath: scarsFile });
    assert.equal(agyDeny.decision, 'deny');
    assert.match(agyDeny.reason, /scar-001/);
    assert.equal('hookSpecificOutput' in agyDeny, false);

    assert.equal(checkPreTool({ command: 'git status' }, { scarsPath: scarsFile }).decision, 'allow');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('result gate verifies local files, JS syntax, and [W]/[O]/[A] provenance', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'engine-gate-'));
  try {
    const srcDir = path.join(tmp, 'src');
    await fs.mkdir(srcDir, { recursive: true });
    await fs.writeFile(path.join(srcDir, 'ok.js'), 'const x = 1;\n', 'utf8');
    await fs.writeFile(path.join(srcDir, 'broken.js'), 'function broken( {\n', 'utf8');

    assert.equal(verifyFiles(['src/ok.js'], { root: tmp }).ok, true);
    assert.equal(verifyFiles(['src/missing.js'], { root: tmp }).ok, false);
    assert.equal(verifyFiles(['src/broken.js'], { root: tmp }).syntaxFailed.length, 1);

    assert.equal(tagProvenance('Tests passed', 'W'), '[W] Tests passed');
    assert.equal(checkProvenance('[W] Verified src/ok.js\n[O] Owner rule', { strict: true }).ok, true);
    assert.equal(checkProvenance('[A] Tests passed and deployed live').ok, false);

    const claimBad = checkReplyClaims('[A] Updated src/ok.js and verified', { root: tmp });
    assert.equal(claimBad.ok, false);

    const claimGood = checkReplyClaims('[W] Updated src/ok.js and verified', { root: tmp, strictProvenance: true });
    assert.equal(claimGood.ok, true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('5-signal queue priority orders express, urgent, aging, and enforces reserved slots', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  const jobs = [
    { id: 'bg-fresh', channel: 'cron', pillar: 'research', enqueuedAt: now - 5 * 60_000 },
    { id: 'bg-aged', channel: 'cron', pillar: 'research', enqueuedAt: now - 65 * 60_000 },
    { id: 'urgent-cue', channel: 'cli', prompt: 'Urgent deadline check', enqueuedAt: now - 1000 },
    { id: 'express-t0', tier: 'tier0', channel: 'cli', enqueuedAt: now },
  ];

  const sorted = sortQueueByPriority(jobs, now);
  assert.deepEqual(sorted.map((j) => j.id), ['express-t0', 'urgent-cue', 'bg-aged', 'bg-fresh']);
  assert.equal(scorePriority(jobs[1], now).tier, 1); // aged from P3 -> P1, capped at P1

  const active = Array.from({ length: 12 }, (_, i) => ({ id: `b-${i}`, origin: 'batch', pillar: 'build' }));
  const batchBlocked = canAdmitPriorityJob({ id: 'b-next', origin: 'batch' }, active, {}, now);
  assert.equal(batchBlocked.allowed, false);
  const interactiveAdmitted = canAdmitPriorityJob({ id: 'p0-live', channel: 'telegram' }, active, {}, now);
  assert.equal(interactiveAdmitted.allowed, true);
});

test('expanded Tier-0 lookups resolve calendar and deliveries with 0 tokens and dedupePromptBlocks prevents double injection', async () => {
  const cal = await resolveTier0('What is on my calendar today?', {
    sources: { calendar: [{ time: '10:00', title: 'Architecture review' }] },
  });
  assert.equal(cal.tier, 0);
  assert.equal(cal.source, 'calendar');
  assert.match(cal.answer, /Architecture review/);

  const del = await resolveTier0('Check delivery status', {
    sources: { deliveries: [{ item: 'Keyboard', status: 'Out for delivery' }] },
  });
  assert.equal(del.tier, 0);
  assert.equal(del.source, 'deliveries');
  assert.match(del.answer, /Out for delivery/);

  const first = dedupePromptBlocks('Task body', [
    { key: 'style', marker: '[STYLE]', content: '[STYLE] Keep replies concise.' },
    { key: 'pack', marker: '[PACK]', content: '[PACK] Build context.' },
  ]);
  assert.deepEqual(first.added, ['style', 'pack']);
  assert.deepEqual(first.skipped, []);

  const second = dedupePromptBlocks(first.prompt, [
    { key: 'style', marker: '[STYLE]', content: '[STYLE] Keep replies concise.' },
    { key: 'extra', marker: '[EXTRA]', content: '[EXTRA] New hint.' },
  ]);
  assert.deepEqual(second.added, ['extra']);
  assert.deepEqual(second.skipped, ['style']);
});
