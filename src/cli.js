#!/usr/bin/env node
import { runtimeOptions, isDeterministicRead } from './runtime-options.js';
import { WarmWorkerPool } from './warm-workers.js';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  runSharedWatch,
  answerFast,
  auditExecutionTrail,
  checkPreTool,
  checkReplyClaims,
  formatTrailAudit,
  resolveIntent,
  loadBlueprints,
  loadEnv,
  loadNodes,
  localNode,
  schedule,
  setupProvider,
  selectAdaptiveSwarmLevel,
  selectInnerTokenBankRoute,
  summarizeInnerTokenBank,
} from './index.js';
import { executeJob } from './worker.js';

const usage = `Usage:
  agent-mesh --shared-watch <accounts> --spec <observations>
  agent-mesh provision <cli> --blueprints <file> [--apply] [--skill <directory>]
  agent-mesh node add|edit <id> --spec <json-file>
  agent-mesh run|plan|fast|audit|steward|gate|token-bank|headroom [--mode auto|fast|think] [--engine NAME] [--capability NAME] [--node PC_OR_WORKER] [--context TEXT] [--attachment PATH] [--data-dir PATH] [--local-model] [--days N] [--trail PATH] [--markdown] [--scars PATH] [--strict-provenance] "task"`;

async function main() {
  const { values, positionals: [action, ...words] } = parseArgs({
    options: {
      'shared-watch': { type: 'string' },
      blueprints: { type: 'string' },
      apply: { type: 'boolean', default: false },
      skill: { type: 'string', multiple: true },
      spec: { type: 'string' },
      mode: { type: 'string', default: 'auto' },
      engine: { type: 'string', default: 'auto' },
      node: { type: 'string', default: 'auto' },
      capability: { type: 'string', default: 'auto' },
      context: { type: 'string', multiple: true },
      attachment: { type: 'string', multiple: true },
      'data-dir': { type: 'string', default: 'data' },
      'local-model': { type: 'boolean', default: false },
      days: { type: 'string', default: '7' },
      trail: { type: 'string', multiple: true },
      markdown: { type: 'boolean', default: false },
      scars: { type: 'string' },
      'strict-provenance': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    console.log(usage);
    return;
  }

  if (values['shared-watch']) {
    if (!values.spec) throw new Error('Supply --spec with local observations');
    console.log(JSON.stringify(await runSharedWatch(values['shared-watch'], JSON.parse(await readFile(values.spec, 'utf8')))));
    return;
  }
  await loadEnv();

  if (action === 'provision') {
    if (words.length !== 1 || !values.blueprints || !['auto', 'pc', 'cloud'].includes(values.node)) throw new Error(usage);
    const result = await setupProvider('agent', { id: words[0], blueprintsFile: values.blueprints,
      workspace: process.env.WORKSPACE || process.cwd(), kind: values.node === 'auto' ? (process.env.WORKER_KIND || 'local') : values.node,
      skills: values.skill ?? [], apply: values.apply });
    console.log(JSON.stringify(result, null, 2));
    if (result.status === 'failed') process.exitCode = 1;
    return;
  }

  if (action === 'node') {
    if (words.length !== 2 || !['add', 'edit'].includes(words[0]) || !values.spec) throw new Error(usage);
    const spec = JSON.parse(await readFile(values.spec, 'utf8'));
    const { token, ...record } = await setupProvider('node', { action: words[0], id: words[1], spec });
    console.log(JSON.stringify(record, null, 2));
    return;
  }

  if (action === 'steward') {
    const commandText = words.join(' ').trim();
    if (!commandText) throw new Error(usage);
    let payload;
    try {
      payload = commandText.startsWith('{') ? JSON.parse(commandText) : { command: commandText };
    } catch {
      payload = null;
    }
    const decision = checkPreTool(payload, { dataDir: values['data-dir'], scarsPath: values.scars });
    console.log(JSON.stringify(decision, null, 2));
    if (decision.decision === 'deny') process.exitCode = 3;
    return;
  }

  if (action === 'gate') {
    const replyText = words.join(' ').trim();
    if (!replyText) throw new Error(usage);
    const report = checkReplyClaims(replyText, { strictProvenance: values['strict-provenance'] });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 3;
    return;
  }

  if (action === 'audit') {
    const days = Number(values.days);
    if (!Number.isFinite(days) || days <= 0) throw new Error('Invalid --days value');
    const files = values.trail?.length ? values.trail : [ `${values['data-dir']}/trail.jsonl` ];
    const report = await auditExecutionTrail(files, { days });
    console.log(values.markdown ? formatTrailAudit(report) : JSON.stringify(report, null, 2));
    return;
  }

  if (action === 'token-bank') {
    const catalog = values.spec ? JSON.parse(await readFile(values.spec, 'utf8')) : {};
    const summary = summarizeInnerTokenBank(catalog);
    const route = selectInnerTokenBankRoute({ catalog, profile: values.mode === 'think' ? 'heavy_code' : 'stateless_fast' });
    console.log(JSON.stringify({
      providers: summary.providerCount,
      models: summary.modelCount,
      pressureMode: route.pressureMode,
      selected: route.selected,
      topCandidates: route.candidates.slice(0, 5),
    }, null, 2));
    return;
  }

  if (action === 'headroom') {
    const samplePrompt = words.join(' ').trim() || 'Compare two architecture options for our deployment pipeline';
    const ladder = selectAdaptiveSwarmLevel(samplePrompt);
    console.log(JSON.stringify({ headroom: ladder.headroom, ladder }, null, 2));
    return;
  }

  const prompt = words.join(' ');
  if (action === 'fast') {
    if (!prompt.trim()) throw new Error(usage);
    const result = await answerFast(prompt, {
      dataDir: values['data-dir'],
      allowLocalModel: values['local-model'],
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (!['run', 'plan'].includes(action) || !prompt.trim()) throw new Error(usage);
  if (!['auto', 'fast', 'think'].includes(values.mode)) throw new Error('Invalid routing mode');

  const runtime = action === 'run' ? await runtimeOptions() : {};
  if (action === 'run' && values.mode !== 'think' && values.engine === 'auto' &&
      values.node === 'auto' && !values.context?.length && !values.attachment?.length && isDeterministicRead(prompt)) {
    const read = await answerFast(prompt, { dataDir: values['data-dir'], sources: runtime.readSources });
    if (read.tier === 0) {
      console.log(read.answer);
      return;
    }
  }

  const configured = await loadNodes(process.env.NODES_CONFIG || 'nodes.json');
  const nodes = configured.length ? configured : [localNode()];
  const intent = await resolveIntent(prompt, {
    tier: values.mode,
    engine: values.engine,
    node: values.node,
    nodeIds: nodes.map(node => node.id),
    capability: values.capability,
    context: values.context,
    attachments: values.attachment?.map(path => ({ path })),
    attachmentRoot: process.env.ATTACHMENT_ROOT || process.cwd(),
  });
  if (action === 'plan') {
    console.log(JSON.stringify(intent, null, 2));
    return;
  }

  const blueprints = await loadBlueprints(values.blueprints);
  const ramMb = Number(process.env.MIN_FREE_RAM_MB || 512);
  if (!Number.isFinite(ramMb) || ramMb < 0) throw new Error('Invalid MIN_FREE_RAM_MB');

  const payload = { prompt, autoTier: values.mode === 'auto' && intent.tier === 'fast', mode: intent.tier, engine: intent.engine, capability: intent.capability, lane: intent.lane,
    hasContext: Boolean(values.context?.length || values.attachment?.length) };
  const pool = new WarmWorkerPool();
  const job = {
    ...payload,
    pcRequired: intent.pcRequired,
    ramBytes: ramMb * 1024 * 1024,
    run: workspace => executeJob(payload, workspace, { ...runtime, pool, blueprints }),
  };

  try {
    const result = await schedule(nodes, job, intent.requestedNode, { blueprints });
    console.log(result?.status === 'queued' ? JSON.stringify(result) : result);
  } finally { await pool.close(); }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
