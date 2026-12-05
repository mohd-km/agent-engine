#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { classifyIntent, loadEnv, loadNodes, localNode, schedule } from './index.js';
import { executeJob } from './worker.js';

const usage = 'Usage: agent-mesh run|plan [--mode auto|fast|think] [--engine NAME] [--node PC_OR_WORKER] [--context TEXT] "task"';

async function main() {
  const { values, positionals: [action, ...words] } = parseArgs({
    options: {
      mode: { type: 'string', default: 'auto' },
      engine: { type: 'string', default: 'auto' },
      node: { type: 'string', default: 'auto' },
      context: { type: 'string', multiple: true },
    },
    allowPositionals: true,
  });
  const prompt = words.join(' ');
  if (!['run', 'plan'].includes(action) || !prompt.trim()) throw new Error(usage);
  if (!['auto', 'fast', 'think'].includes(values.mode)) throw new Error('Invalid routing mode');

  await loadEnv();
  const configured = await loadNodes(process.env.NODES_CONFIG || 'nodes.json');
  const nodes = configured.length ? configured : [localNode()];
  const intent = classifyIntent(prompt, {
    tier: values.mode,
    engine: values.engine,
    node: values.node,
    nodeIds: nodes.map(node => node.id),
    context: values.context,
  });
  if (action === 'plan') {
    console.log(JSON.stringify(intent, null, 2));
    return;
  }

  const ramMb = Number(process.env.MIN_FREE_RAM_MB || 512);
  if (!Number.isFinite(ramMb) || ramMb < 0) throw new Error('Invalid MIN_FREE_RAM_MB');

  const payload = { prompt, mode: intent.tier, engine: intent.engine };
  const job = {
    ...payload,
    ramBytes: ramMb * 1024 * 1024,
    run: () => executeJob(payload, process.env.WORKSPACE || process.cwd()),
  };

  let candidates = intent.pcRequired ? nodes.filter(node => node.kind === 'local') : nodes;
  if (intent.requestedNode === 'auto' && !intent.pcRequired) {
    candidates = [...candidates.filter(node => node.kind === 'cloud'), ...candidates.filter(node => node.kind !== 'cloud')];
  } else if (intent.node === 'cloud') {
    candidates = candidates.filter(node => node.kind === 'cloud');
  } else if (intent.node !== 'pc') {
    candidates = candidates.filter(node => node.id.toLowerCase() === intent.node);
  }
  console.log(await schedule(candidates, job));
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
