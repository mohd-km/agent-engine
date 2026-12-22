#!/usr/bin/env node
import { runtimeOptions, isDeterministicRead } from './runtime-options.js';
import { WarmWorkerPool } from './warm-workers.js';
import { parseArgs } from 'node:util';
import {
  answerFast,
  auditExecutionTrail,
  checkPreTool,
  checkReplyClaims,
  computeQuotaHeadroomFeed,
  formatTrailAudit,
  resolveIntent,
  loadEnv,
  loadNodes,
  localNode,
  schedule,
  selectAdaptiveSwarmLevel,
  selectInnerTokenBankRoute,
  summarizeInnerTokenBank,
} from './index.js';
import { executeJob } from './worker.js';

const usage = 'Usage: agent-mesh run|plan|fast|audit|steward|gate|token-bank|headroom [--mode auto|fast|think] [--engine NAME] [--capability NAME] [--node PC_OR_WORKER] [--context TEXT] [--attachment PATH] [--data-dir PATH] [--local-model] [--days N] [--trail PATH] [--markdown] [--scars PATH] [--strict-provenance] "task"';

async function main() {
  const { values, positionals: [action, ...words] } = parseArgs({
    options: {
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
    },
    allowPositionals: true,
  });

  await loadEnv();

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
    const summary = summarizeInnerTokenBank();
    const route = selectInnerTokenBankRoute({ profile: values.mode === 'think' ? 'heavy_code' : 'stateless_fast' });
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
    const sampleAccounts = [
      { id: 'codex-primary', provider: 'codex', state: 'active', quotaPct: 72 },
      { id: 'claude-pool', provider: 'claude', state: 'active', quotaPct: 58 },
    ];
    const headroom = computeQuotaHeadroomFeed(sampleAccounts);
    const ladder = selectAdaptiveSwarmLevel(samplePrompt, { headroom });
    console.log(JSON.stringify({ headroom, ladder }, null, 2));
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

  const ramMb = Number(process.env.MIN_FREE_RAM_MB || 512);
  if (!Number.isFinite(ramMb) || ramMb < 0) throw new Error('Invalid MIN_FREE_RAM_MB');

  const payload = { prompt, mode: intent.tier, engine: intent.engine, capability: intent.capability, lane: intent.lane,
    hasContext: Boolean(values.context?.length || values.attachment?.length) };
  const pool = new WarmWorkerPool();
  const job = {
    ...payload,
    pcRequired: intent.pcRequired,
    ramBytes: ramMb * 1024 * 1024,
    run: () => executeJob(payload, process.env.WORKSPACE || process.cwd(), { ...runtime, pool }),
  };

  try {
    const result = await schedule(nodes, job, intent.requestedNode);
    console.log(result?.status === 'queued' ? JSON.stringify(result) : result);
  } finally { await pool.close(); }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
