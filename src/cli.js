#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolveIntent, loadEnv, loadNodes, localNode, schedule } from './index.js';
import { executeJob } from './worker.js';

const usage = 'Usage: agent-mesh run|plan [--mode auto|fast|think] [--engine NAME] [--capability NAME] [--node PC_OR_WORKER] [--context TEXT] [--attachment PATH] "task"';

async function main() {
  const { values, positionals: [action, ...words] } = parseArgs({
    options: {
      mode: { type: 'string', default: 'auto' },
      engine: { type: 'string', default: 'auto' },
      node: { type: 'string', default: 'auto' },
      capability: { type: 'string', default: 'auto' },
      context: { type: 'string', multiple: true },
      attachment: { type: 'string', multiple: true },
    },
    allowPositionals: true,
  });
  const prompt = words.join(' ');
  if (!['run', 'plan'].includes(action) || !prompt.trim()) throw new Error(usage);
  if (!['auto', 'fast', 'think'].includes(values.mode)) throw new Error('Invalid routing mode');

  await loadEnv();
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

  const payload = { prompt, mode: intent.tier, engine: intent.engine, capability: intent.capability };
  const job = {
    ...payload,
    pcRequired: intent.pcRequired,
    ramBytes: ramMb * 1024 * 1024,
    run: () => executeJob(payload, process.env.WORKSPACE || process.cwd()),
  };

  const result = await schedule(nodes, job, intent.requestedNode);
  console.log(result?.status === 'queued' ? JSON.stringify(result) : result);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
