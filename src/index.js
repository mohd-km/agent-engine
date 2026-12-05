import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID, createHash} from 'node:crypto';
import {spawn} from 'node:child_process';

import { classifyTier } from './auto-router.js';

export { classifyIntent, classifyTier, engineDirective, nodeDirective } from './auto-router.js';

export function route(task, mode = 'auto') {
  if (!['auto', 'fast', 'think'].includes(mode)) throw new Error('Invalid routing mode');
  return mode === 'auto' ? classifyTier(task).tier : mode;
}
async function readJson(file, fallback) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch(e) { if(e.code === 'ENOENT') return fallback; throw e; } }
async function atomic(file, data) { await fs.mkdir(path.dirname(file),{recursive:true}); const tmp = `${file}.${randomUUID()}.tmp`; try { await fs.writeFile(tmp,JSON.stringify(data,null,2),{mode:0o600}); await fs.rename(tmp,file); } finally { await fs.rm(tmp,{force:true}); } }
export async function claim(file, fn) { const lock = `${file}.lock`; await fs.mkdir(path.dirname(lock),{recursive:true}); let handle; try { handle=await fs.open(lock,'wx',0o600); } catch(e) { if(e.code==='EEXIST') throw new Error(`File is claimed: ${file}`); throw e; } try { return await fn(); } finally { await handle.close(); await fs.unlink(lock); } }
export class Ledger {
  constructor(file='data/cooldowns.json') { this.file=file; }
  async available(id, now=Date.now()) { return (await readJson(this.file,{}))[id] <= now || !(id in await readJson(this.file,{})); }
  async cooldown(id, ms) { await claim(this.file,async()=>{const d=await readJson(this.file,{}); d[id]=Date.now()+ms; await atomic(this.file,d);}); }
}
export async function failover(providers, task, {ledger=new Ledger(), mode='auto'}={}) {
  const errors=[];
  for(const p of providers) {
    if(!await ledger.available(p.id)) { errors.push(`${p.id}: cooldown`); continue; }
    try { return {provider:p.id, result:await p.run(task,route(task,mode))}; }
    catch(e) { errors.push(`${p.id}: ${e.message}`); if(e.status===429) await ledger.cooldown(p.id, e.retryAfterMs ?? 60000); }
  }
  throw new AggregateError(errors.map(x=>new Error(x)),`All providers failed: ${errors.join('; ')}`);
}
export async function schedule(nodes, job, mode='auto') {
  for(const n of nodes) {
    if(mode!=='auto' && n.id!==mode && n.kind!==mode) continue;
    if((job.tags||[]).some(t=>!(n.tags||[]).includes(t))) continue;
    let s; try { s=await n.health(); } catch { continue; }
    if(!s.healthy || s.freeBytes < (job.ramBytes||0) || s.running >= Math.min(n.concurrency, s.maxConcurrency ?? n.concurrency)) continue;
    return await n.dispatch(job);
  }
  throw new Error('No healthy node has capacity and required capabilities');
}
export async function fanout(tasks, worker, {depth=0}={}) {
  if(depth!==0) throw new Error('Nested fan-out is forbidden');
  if(!Array.isArray(tasks) || !tasks.length) throw new Error('Expected a non-empty task array');
  const ids=new Set(); for(const t of tasks) { if(!t.id || ids.has(t.id)) throw new Error('Tasks need distinct IDs'); ids.add(t.id); }
  return Promise.all(tasks.map(async t=>{try { return {id:t.id,status:'fulfilled',value:await worker(t,{depth:1})}; } catch(e) { return {id:t.id,status:'rejected',error:e.message}; }}));
}
export class Queue {
  constructor(dir='data/queue') { this.dir=dir; this.file=path.join(dir,'queue.json'); }
  async change(fn) { return claim(this.file,async()=>{const jobs=await readJson(this.file,[]); const result=await fn(jobs); await atomic(this.file,jobs); return result;}); }
  async enqueue(payload) { return this.change(j=>{const job={id:randomUUID(),payload,status:'pending',attempt:0}; j.push(job); return job;}); }
  async take(node, leaseMs=60000) { return this.change(j=>{const x=j.find(x=>x.status==='pending'); if(!x) return null; Object.assign(x,{status:'running',node,leaseUntil:Date.now()+leaseMs,attempt:x.attempt+1,token:randomUUID()}); return structuredClone(x);}); }
  async finish(id, token, result) { return this.change(j=>{const x=j.find(x=>x.id===id); if(!x || x.status!=='running' || x.token!==token || x.leaseUntil<=Date.now()) throw new Error('Lease lost'); Object.assign(x,{status:'done',result}); delete x.token; return x;}); }
  async reap(now=Date.now()) { return this.change(j=>{const reaped=[]; for(const x of j) if(x.status==='running' && x.leaseUntil<=now) { x.handover={previousNode:x.node,attempt:x.attempt,payload:x.payload,reason:'lease expired'}; x.status='pending'; delete x.token; reaped.push(x.id); } return reaped;}); }
}
export function localNode({id='local', tags=[], concurrency=1}={}) { let running=0; return {id,kind:'local',tags,concurrency,health:async()=>({healthy:true,freeBytes:os.freemem(),running}),dispatch:async job=>{running++; try{return await job.run();}finally{running--;}}}; }
export async function loadEnv(file='.env') { let text; try{text=await fs.readFile(file,'utf8');}catch(e){if(e.code==='ENOENT')return;throw e;} for(const line of text.split(/\r?\n/)){const m=line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);if(m && process.env[m[1]]===undefined) process.env[m[1]]=m[2].startsWith('"') ? JSON.parse(m[2]) : m[2].replace(/^(')(.*)\1$/,'$2');} }
export function apiProvider({id, key, fastModel, thinkModel, baseUrl}) {
  return {id,async run(prompt,tier){const model=tier==='think'?thinkModel:fastModel; let url,headers={'content-type':'application/json'},body;
    if(id==='openai'){url=baseUrl||'https://api.openai.com/v1/responses';headers.authorization=`Bearer ${key}`;body={model,input:prompt};}
    else if(id==='anthropic'){url=baseUrl||'https://api.anthropic.com/v1/messages';headers['x-api-key']=key;headers['anthropic-version']='2023-06-01';body={model,max_tokens:2048,messages:[{role:'user',content:prompt}]};}
    else if(id==='gemini'){url=`${baseUrl||'https://generativelanguage.googleapis.com/v1beta'}/models/${encodeURIComponent(model)}:generateContent`;headers['x-goog-api-key']=key;body={contents:[{parts:[{text:prompt}]}]};}
    else if(id==='ollama'){url=baseUrl||'http://127.0.0.1:11434/api/generate';body={model,prompt,stream:false};}
    else throw new Error('Unsupported provider');
    const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(120000)});if(!response.ok){const e=new Error(`HTTP ${response.status}`);e.status=response.status;const retry=response.headers.get('retry-after');if(retry){const seconds=Number(retry);e.retryAfterMs=Number.isFinite(seconds)?Math.max(0,seconds*1000):Math.max(0,Date.parse(retry)-Date.now());}throw e;} const data=await response.json();return id==='openai'?data.output?.flatMap(x=>x.content||[]).map(x=>x.text||'').join(''):id==='anthropic'?data.content?.map(x=>x.text||'').join(''):id==='gemini'?data.candidates?.[0]?.content?.parts?.map(x=>x.text||'').join(''):data.response;
  }};
}
export function cliProvider({id,command,args=[]}) { return {id,run:(prompt)=>new Promise((resolve,reject)=>{const p=spawn(command,args,{stdio:['pipe','pipe','pipe'],shell:false});let out='',err='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);p.on('error',reject);p.on('close',code=>code===0?resolve(out):reject(new Error(`CLI failed (${code}): ${err}`)));p.stdin.end(prompt);})}; }
export function remoteNode({id,kind='cloud',tags=[],concurrency=1,url,token}) { const headers=token?{authorization:`Bearer ${token}`} : {}; return {id,kind,tags,concurrency,async health(){const r=await fetch(new URL('/health',url),{headers,signal:AbortSignal.timeout(5000)});if(!r.ok)throw new Error(`Health HTTP ${r.status}`);return r.json();},async dispatch(job){const r=await fetch(new URL('/run',url),{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(job),signal:AbortSignal.timeout(120000)});if(!r.ok){const e=new Error(`Dispatch HTTP ${r.status}`);e.noOverflow=true;throw e;}const data=await r.json(); return data.result;}}; }
export function configuredProviders(env=process.env) {const result=[];for(const [id,prefix,fast,think] of [['openai','OPENAI','gpt-4.1-mini','gpt-4.1'],['anthropic','ANTHROPIC','claude-haiku-4-5','claude-sonnet-4-5'],['gemini','GEMINI','gemini-2.5-flash','gemini-2.5-pro']]) {if(env[`${prefix}_API_KEY`])result.push(apiProvider({id,key:env[`${prefix}_API_KEY`],fastModel:env[`${prefix}_FAST_MODEL`]||fast,thinkModel:env[`${prefix}_THINK_MODEL`]||think}));}if(env.OLLAMA_MODEL)result.push(apiProvider({id:'ollama',fastModel:env.OLLAMA_MODEL,thinkModel:env.OLLAMA_THINK_MODEL||env.OLLAMA_MODEL,baseUrl:env.OLLAMA_URL}));return result;}
export async function loadNodes(file='nodes.json') { const configs=await readJson(file,[]);if(!Array.isArray(configs))throw new Error('Node configuration must be an array');return configs.map(c=>c.kind==='local'?localNode(c):remoteNode({...c,token:c.tokenEnv?process.env[c.tokenEnv]:c.token})); }
