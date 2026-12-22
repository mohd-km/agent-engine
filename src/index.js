import { accountState, rankAccounts } from './account-policy.js';
export { accountState, rankAccounts };
export { WarmWorkerPool } from './warm-workers.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID, createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { planBatch } from './batch-planner.js';

import { classifyTier } from './auto-router.js';

export { planBatch };
export { classifyCapability, classifyIntent, classifyLane, classifyTier, engineDirective, nodeDirective, resolveIntent } from './auto-router.js';
export { answerFast, localModelOffload, resolveTier0, shouldOffloadToLocal } from './fast-answer.js';
export { auditExecutionTrail, formatTrailAudit } from './trail-auditor.js';
export { DESTRUCTIVE_SHELL_PATTERNS, checkPreTool, extractPreToolTargets, loadScarVetoes } from './steward-hook.js';
export { PROVENANCE_TAGS, checkProvenance, checkReplyClaims, parseProvenance, tagProvenance, verifyFiles } from './result-gate.js';
export { DEFAULT_PRIORITY_LIMITS, TIER_LABELS, canAdmitPriorityJob, scorePriority, sortQueueByPriority } from './priority.js';
export { dedupePromptBlocks } from './routing-context.js';
export {
  ENGINE_LAYERS,
  PRIMARY_NODE_IDS,
  createAccountLifecycle,
  createEngineSnapshot,
  createNodeRegistry,
  formatCloudSlot,
  formatNodeDisplayName,
  formatPcSlot,
  isAccountExpired,
  isPrimaryNode,
} from './engine-layers.js';
export {
  HARD_GATE_TYPES,
  ONBOARD_KINDS,
  ONBOARD_MODES,
  ONBOARD_PROVIDERS,
  ONBOARD_WATERFALL_STAGES,
  createOnboardingController,
} from './provider-onboarding.js';
export {
  INNER_TOKEN_BANK_PROVIDERS,
  computeQuotaHeadroomFeed,
  scoreInnerTokenBankTelemetry,
  selectAdaptiveSwarmLevel,
  selectInnerTokenBankRoute,
  summarizeInnerTokenBank,
} from './token-bank.js';

export function route(task, mode = 'auto') {
  if (!['auto', 'fast', 'think'].includes(mode)) throw new Error('Invalid routing mode');
  return mode === 'auto' ? classifyTier(task).tier : mode;
}
async function readJson(file, fallback) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch(e) { if(e.code === 'ENOENT') return fallback; throw e; } }
async function atomic(file, data) { await fs.mkdir(path.dirname(file),{recursive:true}); const tmp = `${file}.${randomUUID()}.tmp`; try { await fs.writeFile(tmp,JSON.stringify(data,null,2),{mode:0o600}); await fs.rename(tmp,file); } finally { await fs.rm(tmp,{force:true}); } }
export async function claim(file, fn, { waitMs = 0 } = {}) {
  const lock = file + '.lock';
  const deadline = Date.now() + waitMs;
  await fs.mkdir(path.dirname(lock), { recursive: true });
  let handle;
  while (!handle) {
    try {
      handle = await fs.open(lock, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('File is claimed: ' + file);
      await delay(20);
    }
  }
  try {
    return await fn();
  } finally {
    await handle.close();
    await fs.unlink(lock);
  }
}

// Quota state lives on a shared filesystem. Sign-in failures stay in process memory.
const signInHolds = new Map();
export class Ledger {
  constructor(file = process.env.SHARED_QUOTA_FILE || 'data/cooldowns.json', { host = os.hostname() } = {}) {
    this.file = path.resolve(file);
    this.host = host;
  }

  authKey(id) {
    return JSON.stringify([this.file, this.host, id]);
  }

  async available(id, now = Date.now()) {
    const key = this.authKey(id);
    if (signInHolds.get(key) > now) return false;
    signInHolds.delete(key);
    const holds = await readJson(this.file, {});
    return !Object.hasOwn(holds, id) || holds[id] <= now;
  }

  signInRequired(id, ms = 60_000) {
    signInHolds.set(this.authKey(id), Date.now() + ms);
  }

  async cooldown(id, ms) {
    const duration = Number.isFinite(ms) && ms >= 0 ? ms : 60_000;
    const until = Date.now() + duration;
    await claim(this.file, async () => {
      const holds = Object.assign(Object.create(null), await readJson(this.file, {}));
      holds[id] = Math.max(holds[id] || 0, until);
      await atomic(this.file, holds);
    }, { waitMs: 2000 });
  }
}

/** Drop opt-in accounts unless named and move reserve accounts to the end. */
export function orderProviders(providers, { engine = 'auto' } = {}) {
  const named = engine && engine !== 'auto' ? String(engine).toLowerCase() : '';
  const usable = providers.filter(provider => accountState(provider) !== 'off' && (!provider.optInOnly ||
    (named && [provider.engine, provider.id].some(value => String(value ?? '').toLowerCase() === named))));
  return [...usable.filter(provider => accountState(provider) === 'active'), ...usable.filter(provider => accountState(provider) === 'reserve')];
}

/** Move the first available account with the capability to the front. The remaining order is unchanged. */
export async function preferCapability(providers, capability, { tier, recipe, available = async () => true } = {}) {
  if (!capability || capability === 'general') return providers;
  for (const provider of providers) {
    if (accountState(provider) !== 'active' || (provider.requiresRecipe && !recipe) || !provider.capabilities?.includes(capability)) continue;
    if (tier && provider.tiers && !provider.tiers.includes(tier)) continue;
    if (await available(provider.id)) return [provider, ...providers.filter(other => other !== provider)];
  }
  return providers;
}

export async function failover(providers, task, { ledger = new Ledger(), mode = 'auto', recipe, capability, engine = 'auto', quota, family, pool } = {}) {
  const tier = route(task, mode);
  const errors = [];
  const tried = new Set();
  let ordered = orderProviders(providers, { engine });
  if (engine === 'auto' || !engine) ordered = await preferCapability(ordered, capability, { tier, recipe, available: id => ledger.available(id) });
  if (quota) ordered = await rankAccounts(ordered, { family, tier, quota });
  for (const provider of ordered) {
    if (tried.has(provider.id) || (provider.tiers && !provider.tiers.includes(tier))) continue;
    tried.add(provider.id);
    if (!await ledger.available(provider.id)) {
      errors.push(new Error(provider.id + ': cooldown or local sign-in hold'));
      continue;
    }
    try {
      if (provider.requiresRecipe && !recipe) throw new Error('Missing recipe');
      const result = pool
        ? await pool.run(provider.id, provider.openWorker?.bind(provider), provider.run.bind(provider), task, tier, { recipe })
        : await provider.run(task, tier, { recipe });
      if (tier === 'fast' && (result == null || typeof result === 'string' && !result.trim())) {
        throw new Error('Empty reply');
      }
      return { provider: provider.id, result };
    } catch (error) {
      if (error.code === 'WORKER_DISPATCH_UNCERTAIN') throw error;
      errors.push(new Error(provider.id + ': ' + error.message, { cause: error }));
      if ([429, 503, 529].includes(error.status) || error.code === 'RATE_LIMITED') {
        await ledger.cooldown(provider.id, error.retryAfterMs ?? 60_000);
      } else if (error.status === 401 || error.code === 'SIGN_IN_REQUIRED') {
        ledger.signInRequired(provider.id);
      }
    }
  }
  throw new AggregateError(errors, `All providers failed (${tier}): ${errors.map(error => error.message).join('; ')}`);
}

const isPc = node => ['local', 'pc'].includes(node.kind);

export async function schedule(nodes, job, mode = 'auto', { queue, heavyLoadCap, lightLoadCap } = {}) {
  mode = mode.toLowerCase();
  const jobLane = job.lane === 'light' || job.lane === 'heavy'
    ? job.lane
    : (job.mode === 'fast' && !job.pcRequired && job.capability !== 'code_heavy' ? 'light' : 'heavy');
  const matchesMode = node => {
    if (mode === 'auto') return true;
    if (mode === 'pc') return isPc(node);
    if (mode === 'cloud') return node.kind === 'cloud';
    return node.id.toLowerCase() === mode || node.kind === mode;
  };
  const eligible = nodes.filter(node =>
    (!job.pcRequired || isPc(node)) && matchesMode(node) &&
    (job.tags || []).every(tag => (node.tags || []).includes(tag)));
  const cloud = eligible.filter(node => node.kind === 'cloud');
  const preferCloud = mode === 'auto' && cloud.length > 0;
  let cloudCapped = false;
  let pcOnline = false;
  for (const node of preferCloud ? [...cloud, ...eligible.filter(node => node.kind !== 'cloud')] : eligible) {
    if (preferCloud && node.kind !== 'cloud' && (!isPc(node) || !cloudCapped)) continue;
    let health;
    try {
      health = await node.health();
    } catch {
      continue;
    }
    if (!health?.healthy || health.online === false) continue;
    if (isPc(node)) pcOnline = true;
    const capacity = Math.min(node.concurrency, health.maxConcurrency ?? node.concurrency);
    if (![health.freeBytes, health.running, capacity].every(Number.isFinite) || capacity < 1) continue;
    const nodeLoadCap = jobLane === 'light'
      ? (health.lightLoadCap ?? node.lightLoadCap ?? lightLoadCap)
      : (health.heavyLoadCap ?? node.heavyLoadCap ?? heavyLoadCap);
    const loadExceeded = Number.isFinite(health.loadAvg1m) && Number.isFinite(nodeLoadCap) && health.loadAvg1m > nodeLoadCap;
    if (health.freeBytes < (job.ramBytes || 0) || health.running >= capacity || loadExceeded) {
      if (node.kind === 'cloud') cloudCapped = true;
      continue;
    }
    try {
      return await node.dispatch(job);
    } catch (error) {
      // Only a confirmed refusal before execution is safe to retry on another node.
      if (error.code !== 'CAPACITY_REJECTED') throw error;
      if (node.kind === 'cloud') cloudCapped = true;
    }
  }
  if ((job.pcRequired || mode === 'pc') && (mode === 'auto' || mode === 'pc' || eligible.length) && !pcOnline) {
    const { run, ...payload } = job;
    const target = { kind: 'pc', ...(mode !== 'pc' && mode !== 'auto' && { id: mode }) };
    const pending = await (queue ?? new Queue()).enqueue(payload, { target });
    return { status: 'queued', id: pending.id, reason: 'PC offline', target };
  }
  throw new Error('No healthy node has capacity and required capabilities');
}

const activeBatches = new Map();
export async function fanout(tasks, worker, { depth = 0, activeScopes = [], ...options } = {}) {
  if (depth !== 0) throw new Error('Nested fan-out is forbidden');
  const plans = planBatch(tasks, {
    ...options,
    activeScopes: [...activeScopes, ...activeBatches.values()],
  });
  const writers = plans.filter(plan => plan.worktree);
  for (const { worktree } of writers) {
    if (activeBatches.has(worktree.path)) throw new Error('Worktree is already reserved: ' + worktree.path);
  }
  for (const { worktree, scope } of writers) activeBatches.set(worktree.path, scope);
  try {
    return await Promise.all(plans.map(async ({ task, worktree }) => {
      try {
        const value = await worker(task, { depth: 1, ...(worktree && { worktree }) });
        return { id: task.id, status: 'fulfilled', value };
      } catch (error) {
        return { id: task.id, status: 'rejected', error: error.message };
      }
    }));
  } finally {
    for (const { worktree } of writers) activeBatches.delete(worktree.path);
  }
}
export class Queue {
  constructor(dir='data/queue') { this.dir=dir; this.file=path.join(dir,'queue.json'); }
  async change(fn) {
    return claim(this.file, async () => {
      const jobs = await readJson(this.file, []);
      const result = await fn(jobs);
      await atomic(this.file, jobs);
      return result;
    }, { waitMs: 2000 });
  }
  async enqueue(payload, { target } = {}) {
    return this.change(jobs => {
      const job = { id: randomUUID(), payload, status: 'pending', attempt: 0, ...(target && { target }) };
      jobs.push(job);
      return job;
    });
  }
  async take(node, leaseMs = 60_000) {
    const identity = typeof node === 'string' ? { id: node } : node;
    return this.change(jobs => {
      const job = jobs.find(job => job.status === 'pending' && (!job.target ||
        (job.target.kind !== 'pc' || isPc(identity)) &&
        (!job.target.id || job.target.id === identity.id.toLowerCase()) &&
        (job.payload?.tags || []).every(tag => (identity.tags || []).includes(tag))));
      if (!job) return null;
      Object.assign(job, {
        status: 'running', node: identity.id, leaseUntil: Date.now() + leaseMs,
        attempt: job.attempt + 1, token: randomUUID(),
      });
      return structuredClone(job);
    });
  }
  async finish(id, token, result) { return this.change(j=>{const x=j.find(x=>x.id===id); if(!x || x.status!=='running' || x.token!==token || x.leaseUntil<=Date.now()) throw new Error('Lease lost'); Object.assign(x,{status:'done',result}); delete x.token; return x;}); }
  async reap(now=Date.now()) { return this.change(j=>{const reaped=[]; for(const x of j) if(x.status==='running' && x.leaseUntil<=now) { x.handover={previousNode:x.node,attempt:x.attempt,payload:x.payload,reason:'lease expired'}; x.status='pending'; delete x.token; reaped.push(x.id); } return reaped;}); }
}
export function localNode({ id = 'local', tags = [], concurrency = 1, heavyLoadCap, lightLoadCap } = {}) {
  let running = 0;
  return {
    id, kind: 'local', tags, concurrency,
    ...(Number.isFinite(heavyLoadCap) && { heavyLoadCap }),
    ...(Number.isFinite(lightLoadCap) && { lightLoadCap }),
    health: async () => ({
      healthy: true,
      freeBytes: os.freemem(),
      running,
      loadAvg1m: os.loadavg()[0] || 0,
      ...(Number.isFinite(heavyLoadCap) && { heavyLoadCap }),
      ...(Number.isFinite(lightLoadCap) && { lightLoadCap }),
    }),
    async dispatch(job) {
      if (running >= concurrency) {
        throw Object.assign(new Error('Node is at capacity'), { code: 'CAPACITY_REJECTED' });
      }
      running++;
      try {
        return await job.run();
      } finally {
        running--;
      }
    },
  };
}
export async function loadEnv(file='.env') { let text; try{text=await fs.readFile(file,'utf8');}catch(e){if(e.code==='ENOENT')return;throw e;} for(const line of text.split(/\r?\n/)){const m=line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);if(m && process.env[m[1]]===undefined) process.env[m[1]]=m[2].startsWith('"') ? JSON.parse(m[2]) : m[2].replace(/^(')(.*)\1$/,'$2');} }
export function apiProvider({id, accountId = id, key, fastModel, thinkModel, baseUrl}) {
  return {id: accountId, families: {fast: fastModel, think: thinkModel}, tiers: [fastModel && 'fast', thinkModel && 'think'].filter(Boolean),async run(prompt,tier){const model=tier==='think'?thinkModel:fastModel; let url,headers={'content-type':'application/json'},body;
    if(id==='openai'){url=baseUrl||'https://api.openai.com/v1/responses';headers.authorization=`Bearer ${key}`;body={model,input:prompt};}
    else if(id==='anthropic'){url=baseUrl||'https://api.anthropic.com/v1/messages';headers['x-api-key']=key;headers['anthropic-version']='2023-06-01';body={model,max_tokens:2048,messages:[{role:'user',content:prompt}]};}
    else if(id==='gemini'){url=`${baseUrl||'https://generativelanguage.googleapis.com/v1beta'}/models/${encodeURIComponent(model)}:generateContent`;headers['x-goog-api-key']=key;body={contents:[{parts:[{text:prompt}]}]};}
    else if(id==='ollama'){url=baseUrl||'http://127.0.0.1:11434/api/generate';body={model,prompt,stream:false};}
    else throw new Error('Unsupported provider');
    const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(120000)});if(!response.ok){const e=new Error(`HTTP ${response.status}`);e.status=response.status;const retry=response.headers.get('retry-after');if(retry){const seconds=Number(retry);e.retryAfterMs=Number.isFinite(seconds)?Math.max(0,seconds*1000):Math.max(0,Date.parse(retry)-Date.now());}throw e;} const data=await response.json();return id==='openai'?data.output?.flatMap(x=>x.content||[]).map(x=>x.text||'').join(''):id==='anthropic'?data.content?.map(x=>x.text||'').join(''):id==='gemini'?data.candidates?.[0]?.content?.parts?.map(x=>x.text||'').join(''):data.response;
  }};
}
export function cliProvider({id,command,args=[]}) { return {id,run:(prompt)=>new Promise((resolve,reject)=>{const p=spawn(command,args,{stdio:['pipe','pipe','pipe'],shell:false});let out='',err='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);p.on('error',reject);p.on('close',code=>code===0?resolve(out):reject(new Error(`CLI failed (${code}): ${err}`)));p.stdin.end(prompt);})}; }
export function remoteNode({ id, kind = 'cloud', tags = [], concurrency = 1, url, token }) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  return {
    id, kind, tags, concurrency,
    async health() {
      const response = await fetch(new URL('/health', url), { headers, signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`Health HTTP ${response.status}`);
      return response.json();
    },
    async dispatch(job) {
      const response = await fetch(new URL('/run', url), {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(job),
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) {
        const error = new Error(`Dispatch HTTP ${response.status}`);
        const body = response.status === 503 ? await response.json().catch(() => null) : null;
        if (body?.code === 'CAPACITY_REJECTED') error.code = body.code;
        throw error;
      }
      return (await response.json()).result;
    },
  };
}
export function configuredProviders(env=process.env) {const result=[];for(const [id,prefix,fast,think] of [['openai','OPENAI','gpt-4.1-mini','gpt-4.1'],['anthropic','ANTHROPIC','claude-haiku-4-5','claude-sonnet-4-5'],['gemini','GEMINI','gemini-2.5-flash','gemini-2.5-pro']]) {if(env[`${prefix}_API_KEY`])result.push(apiProvider({id,key:env[`${prefix}_API_KEY`],fastModel:env[`${prefix}_FAST_MODEL`]||fast,thinkModel:env[`${prefix}_THINK_MODEL`]||think}));}if(env.OLLAMA_MODEL)result.push(apiProvider({id:'ollama',fastModel:env.OLLAMA_MODEL,thinkModel:env.OLLAMA_THINK_MODEL||env.OLLAMA_MODEL,baseUrl:env.OLLAMA_URL}));return result;}
export async function loadNodes(file='nodes.json') { const configs=await readJson(file,[]);if(!Array.isArray(configs))throw new Error('Node configuration must be an array');return configs.map(c=>c.kind==='local'?localNode(c):remoteNode({...c,token:c.tokenEnv?process.env[c.tokenEnv]:c.token})); }
