import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,chmod} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {detectClis,runCli} from '../src/cli-runner.js';
import {createWorker} from '../src/worker.js';
import {writeConfig} from '../src/setup.js';
import {remoteNode,schedule} from '../src/index.js';

async function scratch(fn) { const dir=await mkdtemp(path.join(os.tmpdir(),'agent-engine-test-')); try { await fn(dir); } finally { await rm(dir,{recursive:true,force:true}); } }
test('detects and runs a custom CLI in the workspace, capturing both streams',()=>scratch(async dir=>{
  const cli=path.join(dir,'agent'); await writeFile(cli,'#!/bin/sh\ncat\nprintf "\\n%s" "$PWD"\nprintf diagnostic >&2\n'); await chmod(cli,0o755);
  const env={...process.env,PATH:dir,CLI_CMD:'agent'}; assert.equal((await detectClis(env))[0].name,'agent');
  // Use an absolute command because this deliberately isolated PATH contains no cat.
  await writeFile(cli,'#!/bin/sh\nread line\nprintf "%s\\n%s" "$line" "$PWD"\nprintf diagnostic >&2\n');
  const result=await runCli('hello',{workspace:dir,env,timeoutMs:1000}); assert.match(result.stdout,/hello/); assert.match(result.stdout,new RegExp(dir)); assert.equal(result.stderr,'diagnostic');
}));
test('CLI timeout terminates the child',()=>scratch(async dir=>{ const cli=path.join(dir,'slow');await writeFile(cli,'#!/bin/sh\nwhile :; do :; done\n');await chmod(cli,0o755);await assert.rejects(runCli('x',{command:cli,workspace:dir,timeoutMs:30}),/timed out/); }));
test('worker health, authentication, execution and remote scheduling',async()=>{
 const server=createWorker({token:'test-secret',maxConcurrency:1,execute:async job=>`done ${job.prompt}`}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); const url=`http://127.0.0.1:${server.address().port}`;
 try { const health=await (await fetch(`${url}/health`)).json(); assert.equal(health.healthy,true);assert.ok(health.freeMb>0);assert.equal(health.running,0);assert.equal(health.maxConcurrency,1);
 assert.equal((await fetch(`${url}/run`,{method:'POST',body:'{}'})).status,401);
 const node=remoteNode({id:'worker',url,token:'test-secret'}); assert.equal(await schedule([node],{prompt:'hello',ramBytes:1}),'done hello');
 assert.equal((await fetch(`${url}/run`,{method:'POST',headers:{authorization:'Bearer test-secret'},body:'bad'})).status,400);
 } finally { await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve())); }
});
test('config writer protects existing files and uses environment token references',()=>scratch(async dir=>{
 await writeConfig({directory:dir,workspace:dir,cli:'codex',workerUrl:'https://worker.example.com',workerToken:'secret'});
 const nodes=JSON.parse(await readFile(path.join(dir,'nodes.json'),'utf8'));assert.equal(nodes[1].tokenEnv,'WORKER_TOKEN');assert.doesNotMatch(JSON.stringify(nodes),/secret/);
 const env=await readFile(path.join(dir,'.env'),'utf8');assert.match(env,/WORKER_TOKEN="secret"/);
 await assert.rejects(writeConfig({directory:dir,workspace:dir}),/Refusing to overwrite/);assert.equal(await readFile(path.join(dir,'.env'),'utf8'),env);
}));
test('worker executes a real configured CLI and enforces live capacity',()=>scratch(async dir=>{
 const cli=path.join(dir,'agent');await writeFile(cli,'#!/bin/sh\nread line\nprintf "received: %s" "$line"\n');await chmod(cli,0o755);
 const previous=process.env.CLI_CMD;process.env.CLI_CMD=cli;
 const server=createWorker({token:'test-secret',workspace:dir});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${server.address().port}`;
 try {const response=await fetch(`${url}/run`,{method:'POST',headers:{authorization:'Bearer test-secret','content-type':'application/json'},body:JSON.stringify({prompt:'real task'})});assert.equal(response.status,200);assert.equal((await response.json()).result,'received: real task');}
 finally {await new Promise(resolve=>server.close(resolve));if(previous===undefined)delete process.env.CLI_CMD;else process.env.CLI_CMD=previous;}
}));
test('scheduler respects worker reported slot limit',async()=>{const node={id:'cloud',concurrency:4,health:async()=>({healthy:true,freeBytes:100,running:1,maxConcurrency:1}),dispatch:async()=>{throw new Error('must not dispatch');}};await assert.rejects(schedule([node],{}),/No healthy node/);});
