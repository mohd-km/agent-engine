import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertDispatchAllowed, buildReviewPacket, checkDispatch, createJobControlHandler, createJobControls, decompose,
  detectStuck, formatFrictionReport, laneFor, loadProjectPolicies, parseReview, pickReviewer, planParallelSpawn,
  projectAutonomy, scanFriction, signatureOf, sizeDiff, waves,
} from '../src/index.js';

test('autonomy defaults to manual and refuses background dispatch without opt-in', t => {
  const projects = { alpha: { autonomy: 'auto' }, beta: { autonomy: 'manual' }, gamma: { autonomy: 'yolo' } };
  assert.equal(projectAutonomy(projects, 'alpha'), 'auto');
  assert.equal(projectAutonomy(projects, 'gamma'), 'manual');
  assert.equal(projectAutonomy(projects, 'missing'), 'manual');
  assert.equal(projectAutonomy(undefined, undefined), 'manual');
  assert.equal(checkDispatch({ project: 'alpha', projects }).allowed, true);
  const refused = checkDispatch({ project: 'beta', projects });
  assert.equal(refused.allowed, false);
  assert.equal(refused.code, 'AUTONOMY_MANUAL');
  assert.equal(checkDispatch({ project: 'beta', projects, background: false }).allowed, true);
  assert.match(checkDispatch({ project: 'beta', projects, approval: 'apv-7' }).reason, /approved once \(apv-7\)/);
  assert.equal(checkDispatch({}).allowed, false);
  assert.throws(() => assertDispatchAllowed({ project: 'gamma', projects }), e => e.code === 'AUTONOMY_MANUAL');
  const dir = mkdtempSync(join(tmpdir(), 'autonomy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'projects.json'), JSON.stringify({ projects }));
  assert.deepEqual(loadProjectPolicies(join(dir, 'projects.json')), projects);
  assert.deepEqual(loadProjectPolicies(join(dir, 'none.json')), {});
});

test('the front door splits a request into laned subtasks and waves', () => {
  const list = decompose('1. Fix the login bug and add tests\n2. Write a release note in the docs file\n3. Open the pricing page and check the plan names\n4. Summarise last week in three lines');
  assert.deepEqual(list.map(s => s.lane), ['code', 'write', 'browse', 'text']);
  assert.deepEqual(waves(list), [['s1', 's2', 's3', 's4']]);
  const chain = decompose('Fix the failing test, then deploy the build; also draft a summary of changes');
  assert.deepEqual(chain.map(s => [s.text, s.dependsOn]), [['Fix the failing test', []], ['deploy the build', ['s1']], ['draft a summary of changes', []]]);
  assert.deepEqual(waves(chain), [['s1', 's3'], ['s2']]);
  assert.equal(decompose('Explain how DNS works').length, 1);
  assert.equal(decompose('a; b; c; d; e; f; g; h'.replace(/(\w)/g, 'do $1'), { maxSubtasks: 3 }).length, 3);
  assert.equal(laneFor('click through the website checkout'), 'browse');
  assert.throws(() => decompose(''), /request text/);
  assert.throws(() => waves([{ id: 's1', dependsOn: ['s2'] }, { id: 's2', dependsOn: ['s1'] }]), /loop/);
});

test('parallel spawn pulses quota once, spills to reserve and keeps text-only accounts on text work', async () => {
  let probes = 0;
  const accounts = [
    { id: 'main-a', state: 'active', agentic: true, type: 'cli', quotaPct: 80 },
    { id: 'main-b', state: 'active', agentic: true, type: 'cli', quotaPct: 60 },
    { id: 'spare', state: 'reserve', agentic: true, type: 'cli', quotaPct: 90 },
    { id: 'text-api', state: 'active', textOnly: true, quotaPct: 95 },
  ];
  const subtasks = decompose('1. Fix the login bug\n2. Refactor the billing api\n3. Update the config file for staging\n4. Open the status page and read the banner\n5. Write the changelog file\n6. Summarise the incident in two lines');
  const plan = await planParallelSpawn(subtasks, {
    accounts,
    nodes: [{ id: 'cloud-1', kind: 'cloud', slots: 3 }, { id: 'pc-1', kind: 'pc', slots: 3 }],
    probe: account => { probes++; return { quotaPct: account.id === 'main-b' ? 50 : account.quotaPct }; },
    perAccountLimit: 2,
  });
  assert.equal(probes, 4, 'one live pulse per account for the whole batch');
  assert.deepEqual(plan.pulse, { fresh: 4, stale: 0 });
  const byId = Object.fromEntries(plan.spawns.map(s => [s.id, s]));
  for (const s of plan.spawns) if (s.lane !== 'text') assert.notEqual(s.account, 'text-api', `${s.id} went to a text-only account`);
  assert.equal(byId.s6.account, 'text-api');
  assert.ok(plan.spilled >= 1, 'busy main accounts spill to the reserve account');
  assert.ok(plan.spawns.some(s => s.account === 'spare' && s.spilled));
  assert.deepEqual(new Set(plan.spawns.map(s => s.machine)), new Set(['cloud', 'pc']));
  assert.ok(plan.blocked.every(b => b.reason));
  await assert.rejects(planParallelSpawn(subtasks, { accounts }), /node/);
});

test('parallel spawn blocks agentic work when only text-only accounts are left', async () => {
  const plan = await planParallelSpawn(decompose('Fix the login bug'), {
    accounts: [{ id: 'text-api', state: 'active', textOnly: true }], nodes: [{ id: 'n', slots: 1 }],
  });
  assert.equal(plan.spawns.length, 0);
  assert.equal(plan.blocked[0].skipped[0].reason, 'text_only');
});

test('diff review goes to another harness, stays read-only and sizes the diff', () => {
  const small = 'diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@\n-old\n+new\n+more\n';
  assert.deepEqual(sizeDiff(small), { mode: 'inline', chars: small.length, files: ['x.js'], added: 2, removed: 1 });
  const reviewers = [{ id: 'r1', harness: 'alpha-cli' }, { id: 'r2', harness: 'beta-cli' }];
  assert.equal(pickReviewer({ harness: 'alpha-cli' }, reviewers).id, 'r2');
  assert.throws(() => pickReviewer('alpha-cli', [reviewers[0]]), /other than alpha-cli/);
  const packet = buildReviewPacket({ diff: small, author: { harness: 'alpha-cli' }, reviewers, goal: 'Rename a field' });
  assert.equal(packet.readOnly, true);
  assert.equal(packet.harness, 'beta-cli');
  assert.equal(packet.diffMode, 'inline');
  assert.match(packet.prompt, /read-only/);
  assert.match(packet.prompt, /\+new/);
  assert.ok(!packet.allowedTools.some(t => /write|edit|push/.test(t)));
  const big = small + '+x\n'.repeat(5000);
  const large = buildReviewPacket({ diff: big, author: 'alpha-cli', reviewers, repo: 'repo', base: 'main', head: 'feature/x' });
  assert.equal(large.diffMode, 'self_collect');
  assert.deepEqual(large.collect, ['git', '-C', 'repo', 'diff', '--end-of-options', 'main..feature/x']);
  assert.doesNotMatch(large.prompt, /\+x\n\+x/);
  assert.throws(() => buildReviewPacket({ diff: big, author: 'alpha-cli', reviewers, base: 'main; rm -rf /' }), /Unsafe git ref/);
});

test('review replies fail closed and stuck agents are detected for rescue', () => {
  assert.deepEqual(parseReview('Sure: {"verdict":"approve","findings":[]}'), { verdict: 'approve', findings: [], parsed: true });
  assert.equal(parseReview('{"verdict":"approve","findings":[{"severity":"high","issue":"SQL injection"}]}').verdict, 'changes');
  assert.equal(parseReview('looks fine to me').verdict, 'changes');
  assert.equal(parseReview('looks fine to me').parsed, false);
  const now = 1_000_000_000;
  assert.equal(detectStuck({ status: 'running', lastProgressAt: now - 11 * 60_000 }, { now }).stuck, true);
  assert.equal(detectStuck({ status: 'running', lastProgressAt: now, errors: ['Timeout after 30s', 'Timeout after 31s', 'Timeout after 29s'] }, { now }).stuck, true);
  assert.equal(detectStuck({ status: 'running', lastProgressAt: now, errors: ['a', 'b', 'c'] }, { now }).stuck, false);
  assert.equal(detectStuck({ status: 'done' }, { now }).stuck, false);
  const rescue = buildReviewPacket({ mode: 'rescue', diff: '+partial\n', author: 'alpha-cli', reviewers: [{ harness: 'beta-cli' }], errors: ['Timeout after 30s'] });
  assert.equal(rescue.mode, 'rescue');
  assert.match(rescue.prompt, /stuck/);
  assert.match(rescue.prompt, /Timeout after 30s/);
});

test('job controls steer, cancel, retry, switch machines and read diffs', async () => {
  let clock = 0;
  const jobs = createJobControls({ maxRetries: 1, now: () => ++clock, getDiff: job => `+++ b/${job.id}.js\n+line\n` });
  jobs.add({ id: 'j1', prompt: 'Fix it', status: 'running' });
  assert.equal(jobs.steer('j1', 'Use the existing helper').notes.length, 1);
  assert.equal(jobs.switchMachine('j1', 'pc').machine, 'pc');
  assert.equal(jobs.get('j1').status, 'queued');
  assert.throws(() => jobs.switchMachine('j1', 'pc'), /already on pc/);
  assert.throws(() => jobs.switchMachine('j1', 'moon'), /cloud or pc/);
  assert.equal(jobs.cancel('j1').status, 'cancelled');
  assert.throws(() => jobs.steer('j1', 'late note'), /cancelled/);
  assert.equal(jobs.retry('j1').attempts, 1);
  jobs.update('j1', { status: 'failed' });
  assert.throws(() => jobs.retry('j1'), /Retry limit/);
  const diff = await jobs.diff('j1');
  assert.equal(diff.mode, 'inline');
  assert.deepEqual(diff.files, ['j1.js']);
  assert.deepEqual(jobs.get('j1').history.map(h => h.action), ['add', 'steer', 'switch_machine', 'cancel', 'retry', 'update']);
  assert.throws(() => jobs.get('nope'), /Unknown job/);
});

test('job control routes need a token and map to the controls', async t => {
  const jobs = createJobControls({ getDiff: () => '+x\n' });
  jobs.add({ id: 'j2', prompt: 'Do it', status: 'running' });
  const handle = createJobControlHandler(jobs, { token: 'secret' });
  const server = http.createServer(async (req, res) => { if (!(await handle(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, auth = 'Bearer secret' } = {}) =>
    fetch(base + path, { method, headers: { authorization: auth, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.equal((await call('/jobs/j2', { auth: 'Bearer wrong' })).status, 401);
  assert.equal((await call('/elsewhere')).status, 404);
  assert.equal((await (await call('/jobs/j2/steer', { method: 'POST', body: { note: 'smaller change' } })).json()).notes[0].note, 'smaller change');
  assert.equal((await (await call('/jobs/j2/switch', { method: 'POST', body: { machine: 'pc' } })).json()).machine, 'pc');
  assert.equal((await (await call('/jobs/j2/diff')).json()).added, 1);
  assert.equal((await (await call('/jobs/j2/cancel', { method: 'POST' })).json()).status, 'cancelled');
  assert.equal((await call('/jobs/j2/cancel', { method: 'POST' })).status, 409);
  assert.equal((await call('/jobs/missing')).status, 404);
  assert.equal((await call('/jobs/j2/steer')).status, 405);
  assert.throws(() => createJobControlHandler(jobs, {}), /bearer token/);
});

test('the friction scanner turns repeated failures into repair proposals with zero tokens', () => {
  const now = Date.parse('2030-01-10T00:00:00Z');
  const day = 24 * 60 * 60_000;
  const events = [
    ...[1, 2, 3, 4, 5, 6].map(i => ({ at: now - i * 60_000, action: 'deploy.release', ok: false, error: `Request timed out after ${i}000 ms` })),
    ...[1, 2, 3].map(i => ({ at: now - i * day, action: 'sync.pull', ok: false, error: `ENOENT: no such file /srv/data/${i}.json` })),
    { at: now - 60_000, action: 'mail.read', ok: false, error: '401 unauthorised' },
    { at: now - 30 * day, action: 'old.step', ok: false, error: 'timeout' },
    { at: now - 60_000, action: 'deploy.release', ok: true },
  ];
  const report = scanFriction(events, { now });
  assert.equal(report.tokens, 0);
  assert.equal(report.scanned, 10);
  assert.deepEqual(report.friction.map(f => [f.action, f.count, f.severity]), [['deploy.release', 6, 'high'], ['sync.pull', 3, 'medium']]);
  assert.match(report.friction[0].repair, /timeout/);
  assert.match(report.friction[1].repair, /path/);
  assert.equal(signatureOf('ENOENT: no such file /a/b/c.json'), signatureOf('ENOENT: no such file /x/y.json'));
  assert.match(formatFrictionReport(report), /2 friction points in 10 failures/);
  assert.equal(formatFrictionReport(scanFriction([], { now })), 'No repeated friction in 0 failures.');
});

test('the worker refuses background jobs for manual projects', async t => {
  const { createWorker } = await import('../src/worker.js');
  const server = createWorker({
    token: 'gate-fixture', detect: async () => [], execute: async job => `ran ${job.project}`,
    projects: { nightly: { autonomy: 'auto' }, client: { autonomy: 'manual' } },
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/run`;
  const post = body => fetch(url, { method: 'POST', headers: { authorization: 'Bearer gate-fixture' }, body: JSON.stringify({ prompt: 'tidy logs', ...body }) });
  const refused = await post({ background: true, project: 'client' });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, 'AUTONOMY_MANUAL');
  assert.equal((await post({ background: true })).status, 403);
  assert.equal((await (await post({ background: true, project: 'nightly' })).json()).result, 'ran nightly');
  assert.equal((await (await post({ background: true, project: 'client', approval: 'apv-1' })).json()).result, 'ran client');
  assert.equal((await post({ project: 'client' })).status, 200);
});
