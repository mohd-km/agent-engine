import {answerFast,auditExecutionTrail,classifyIntent,failover,Ledger,schedule,fanout,Queue} from './index.js';
import {mkdtemp,rm} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import readline from 'node:readline/promises';
const dir=await mkdtemp(path.join(os.tmpdir(),'mesh-demo-'));try {
if(process.stdin.isTTY){const r=readline.createInterface({input:process.stdin,output:process.stdout});await r.question('Press Enter to run the simulation: ');r.close();}
const examples = [
  ['Quick lookup', 'Show the latest build number'],
  ['Architecture review', 'Compare both architectures and list the risks'],
  ['Explicit overrides', 'Engine: Codex. Mode: fast. Run this on my PC. Count the files.'],
  ['Contextual follow-up', 'Take another look at this', { context: ['Review the payment migration risks'] }],
];
for (const [label, prompt, options] of examples) {
  const { tier, lane, engine, node, why } = classifyIntent(prompt, options);
  console.log(label + ':', { tier, lane, engine, node, why });
}
const tier0 = await answerFast('Check sync health', { sources: { health: { status: 'ok', lastSync: '2026-12-06T08:00:00Z' } } });
console.log('Tier-0 deterministic (0 tokens):', tier0);
const laneNodes = [
  { id: 'cloud', kind: 'cloud', concurrency: 2, heavyLoadCap: 10, lightLoadCap: 16, health: async () => ({ healthy: true, freeBytes: 1000, running: 0, loadAvg1m: 12.4 }), dispatch: async (j) => `cloud:${j.lane}` },
  { id: 'local', kind: 'local', concurrency: 2, heavyLoadCap: 10, lightLoadCap: 16, health: async () => ({ healthy: true, freeBytes: 1000, running: 0, loadAvg1m: 2.1 }), dispatch: async (j) => `local:${j.lane}` },
];
console.log('Light-lane under cloud load 12.4:', await schedule(laneNodes, { lane: 'light', ramBytes: 10 }));
console.log('Heavy-lane under cloud load 12.4:', await schedule(laneNodes, { lane: 'heavy', ramBytes: 10 }));
const bad={id:'primary',run:async()=>{const e=new Error('simulated rate limit');e.status=429;throw e;}},good={id:'backup',run:async()=> 'completed'};
console.log('Failover:',await failover([bad,good],'hello',{ledger:new Ledger(path.join(dir,'ledger.json'))}));
const nodes=[{id:'cloud',kind:'cloud',concurrency:1,health:async()=>({healthy:true,freeBytes:100,running:1}),dispatch:async()=> 'cloud'},{id:'local',kind:'local',concurrency:1,health:async()=>({healthy:true,freeBytes:100,running:0}),dispatch:async()=> 'local'}];console.log('Scheduler overflow:',await schedule(nodes,{ramBytes:10}));
console.log('Parallel results:',await fanout([{id:'a'},{id:'b'}],async t=>`done ${t.id}`));
const now = new Date().toISOString();
const audit = await auditExecutionTrail([
  { timestamp: now, actor: 'codex', project: 'billing', outcome: 'Exported monthly invoice totals for review' },
  { timestamp: now, actor: 'codex', project: 'billing', outcome: 'Exported monthly invoice totals for summary' },
  { timestamp: now, actor: 'claude', project: 'billing', outcome: 'Exported monthly invoice totals again' },
  { timestamp: now, actor: 'queue', project: 'queue', outcome: 'job held in the queue: high server load (14, cap 10)' },
]);
console.log('7-day trail audit:', { repeatedPatterns: audit.repeatedPatterns.length, queueLoadHolds: audit.queueLoadHolds });
const q=new Queue(dir);await q.enqueue({task:'example'});await q.take('node-a',0);console.log('Reaped stale jobs:',(await q.reap()).length);
}finally{await rm(dir,{recursive:true,force:true});}
