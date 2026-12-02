#!/usr/bin/env node
import {loadEnv,loadNodes,localNode,schedule} from './index.js';
import {executeJob} from './worker.js';
await loadEnv();
const args=process.argv.slice(2);
const modeIndex=args.indexOf('--mode'); let mode='auto';
if(modeIndex!==-1){mode=args[modeIndex+1];args.splice(modeIndex,2);}
if(args[0]==='run' && args.length>1 && ['auto','fast','think'].includes(mode)) {
  try {
    const prompt=args.slice(1).join(' ');
    const ramMb=Number(process.env.MIN_FREE_RAM_MB || 512);
    if (!Number.isFinite(ramMb) || ramMb < 0) throw new Error('Invalid MIN_FREE_RAM_MB');
    const job={prompt,mode,ramBytes:ramMb * 1024 * 1024,run:()=>executeJob({prompt,mode},process.env.WORKSPACE || process.cwd())};
    const nodes=await loadNodes(process.env.NODES_CONFIG || 'nodes.json');
    console.log(await schedule(nodes.length ? nodes : [localNode()],job));
  } catch(e) {console.error(e.message);process.exitCode=1;}
} else {console.error('Usage: node src/cli.js run [--mode auto|fast|think] "task"');process.exitCode=1;}
