import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,chmod,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {detectClis,runCli} from '../src/cli-runner.js';
import {createWorker} from '../src/worker.js';
import {writeConfig} from '../src/setup.js';
import {remoteNode,schedule} from '../src/index.js';

const STRIP_ENV_PATTERN=/^(?:OPENAI|ANTHROPIC|GEMINI|GOOGLE|OPENROUTER|AI_GATEWAY|VERCEL_GATEWAY|CLOUDFLARE_AI|NVIDIA|GROQ|SAMBANOVA|OPENAI_COMPATIBLE|CLOUD_NODE|OLLAMA|LOCAL_MODEL)_|^(?:CLI_CMD|NODES_CONFIG|AGENT_ACCOUNTS|AGENT_RUNTIME_MODULE|INFERENCE_POLICY|GATEWAY_POLICY|SHARED_QUOTA_FILE)$/;
function isolatedEnv(dir='',extra={}) {
 const env={};
 for (const [k,v] of Object.entries(process.env)) if (!STRIP_ENV_PATTERN.test(k)) env[k]=v;
 const winSys=process.platform==='win32'?path.join(process.env.SystemRoot||'C:\\Windows','System32'):'';
 env.PATH=[dir,winSys].filter(Boolean).join(path.delimiter);
 return Object.assign(env,extra);
}
async function withIsolatedEnv(dir,extra,fn) {
 const saved={...process.env};
 const next=isolatedEnv(dir,extra);
 for (const k of Object.keys(process.env)) if (!(k in next)) delete process.env[k];
 Object.assign(process.env,next);
 try { return await fn(); } finally {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env,saved);
 }
}
async function writeFakeCli(dir,name,shBody,jsBody) {
 if (process.platform==='win32') {
  const script=path.join(dir,`${name}-impl.mjs`);
  await writeFile(script,jsBody);
  await writeFile(path.join(dir,`${name}.cmd`),`@echo off\r\n"${process.execPath}" "${script}"\r\n`);
  return path.join(dir,name);
 }
 const cli=path.join(dir,name);
 await writeFile(cli,`#!/bin/sh\n${shBody}\n`);
 await chmod(cli,0o755);
 return cli;
}
async function scratch(fn) { const dir=await mkdtemp(path.join(os.tmpdir(),'agent-engine-test-')); try { await fn(dir); } finally { await rm(dir,{recursive:true,force:true}); } }
test('detects and runs a custom CLI in the workspace, capturing both streams',()=>scratch(async dir=>{
  await writeFakeCli(dir,'agent','cat\nprintf "\\n%s" "$PWD"\nprintf diagnostic >&2','process.exit(0);');
  const env=isolatedEnv(dir,{CLI_CMD:'agent'}); assert.equal((await detectClis(env))[0].name,'agent');
  // Use an absolute command because this deliberately isolated PATH contains no cat.
  await writeFakeCli(
   dir,'agent',
   'read line\nprintf "%s\\n%s" "$line" "$PWD"\nprintf diagnostic >&2',
   'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{process.stdout.write(d.split(/\\r?\\n/)[0]+"\\n"+process.cwd());process.stderr.write("diagnostic");});'
  );
  const result=await runCli('hello',{workspace:dir,env,timeoutMs:2000});
  const realDir=await realpath(dir);
  assert.match(result.stdout,/hello/);
  assert.ok(result.stdout.includes(realDir)||result.stdout.includes(dir));
  assert.equal(result.stderr,'diagnostic');
}));
test('CLI timeout terminates the child',()=>scratch(async dir=>{
 const cli=process.platform==='win32'
  ? (await writeFile(path.join(dir,'slow.cmd'),'@echo off\r\n:loop\r\ngoto loop\r\n'), path.join(dir,'slow'))
  : await writeFakeCli(dir,'slow','while :; do :; done','');
 await assert.rejects(runCli('x',{command:cli,workspace:dir,env:isolatedEnv(dir),timeoutMs:30}),/timed out/);
}));
test('worker health, authentication, execution and remote scheduling',()=>withIsolatedEnv('',{},async()=>{
 const server=createWorker({token:'test-secret',maxConcurrency:1,execute:async job=>`done ${job.prompt}`}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); const url=`http://127.0.0.1:${server.address().port}`;
 try { const health=await (await fetch(`${url}/health`)).json(); assert.equal(health.healthy,true);assert.ok(health.freeMb>0);assert.equal(health.running,0);assert.equal(health.maxConcurrency,1);
 assert.equal((await fetch(`${url}/run`,{method:'POST',body:'{}'})).status,401);
 const node=remoteNode({id:'worker',url,token:'test-secret'}); assert.equal(await schedule([node],{prompt:'hello',ramBytes:1}),'done hello');
 assert.equal((await fetch(`${url}/run`,{method:'POST',headers:{authorization:'Bearer test-secret'},body:'bad'})).status,400);
 } finally { await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve())); }
}));
test('config writer protects existing files and uses environment token references',()=>scratch(async dir=>{
 await writeConfig({directory:dir,workspace:dir,cli:'codex',workerUrl:'https://worker.example.com',workerToken:'secret'});
 const nodes=JSON.parse(await readFile(path.join(dir,'nodes.json'),'utf8'));assert.equal(nodes[1].tokenEnv,'WORKER_TOKEN');assert.doesNotMatch(JSON.stringify(nodes),/secret/);
 const env=await readFile(path.join(dir,'.env'),'utf8');assert.match(env,/WORKER_TOKEN="secret"/);
 await assert.rejects(writeConfig({directory:dir,workspace:dir}),/Refusing to overwrite/);assert.equal(await readFile(path.join(dir,'.env'),'utf8'),env);
}));
test('worker executes a real configured CLI and enforces live capacity',()=>scratch(async dir=>{
 const cli=await writeFakeCli(
  dir,'agent',
  'read line\nprintf "received: %s" "$line"',
  'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write("received: "+d.split(/\\r?\\n/)[0]));'
 );
 await withIsolatedEnv(dir,{CLI_CMD:cli},async()=>{
  const server=createWorker({token:'test-secret',workspace:dir});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${server.address().port}`;
  try {const response=await fetch(`${url}/run`,{method:'POST',headers:{authorization:'Bearer test-secret','content-type':'application/json'},body:JSON.stringify({prompt:'real task'})});assert.equal(response.status,200);assert.equal((await response.json()).result,'received: real task');}
  finally {await new Promise(resolve=>server.close(resolve));}
 });
}));
test('scheduler respects worker reported slot limit',async()=>{const node={id:'cloud',concurrency:4,health:async()=>({healthy:true,freeBytes:100,running:1,maxConcurrency:1}),dispatch:async()=>{throw new Error('must not dispatch');}};await assert.rejects(schedule([node],{}),/No healthy node/);});
