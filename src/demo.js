import {classifyIntent,failover,Ledger,schedule,fanout,Queue} from './index.js';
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
  const { tier, engine, node, why } = classifyIntent(prompt, options);
  console.log(label + ':', { tier, engine, node, why });
}
const bad={id:'primary',run:async()=>{const e=new Error('simulated rate limit');e.status=429;throw e;}},good={id:'backup',run:async()=> 'completed'};
console.log('Failover:',await failover([bad,good],'hello',{ledger:new Ledger(path.join(dir,'ledger.json'))}));
const nodes=[{id:'cloud',kind:'cloud',concurrency:1,health:async()=>({healthy:true,freeBytes:100,running:1}),dispatch:async()=> 'cloud'},{id:'local',kind:'local',concurrency:1,health:async()=>({healthy:true,freeBytes:100,running:0}),dispatch:async()=> 'local'}];console.log('Scheduler overflow:',await schedule(nodes,{ramBytes:10}));
console.log('Parallel results:',await fanout([{id:'a'},{id:'b'}],async t=>`done ${t.id}`));
const q=new Queue(dir);await q.enqueue({task:'example'});await q.take('node-a',0);console.log('Reaped stale jobs:',(await q.reap()).length);
}finally{await rm(dir,{recursive:true,force:true});}
