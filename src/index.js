import { prefixes, inferenceStates, validateModel } from './inference-policy.js';
export * from './inference-policy.js';
export * from './engine-cost.js';
import { accountState, sharedWatch } from './account-policy.js';
export { accountState, sharedWatch };
import { DESKTOP_RAM_FLOOR_BYTES, isTextOnlyProvider } from './execution-tier.js';
export { ownerLocked, selectBestAccount, updateProfile } from './account-policy.js';
export * from './execution-tier.js';
export { WarmWorkerPool } from './warm-workers.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID, createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { planBatch } from './batch-planner.js';

import { checkNodeEligibility, loadBlueprints, workspaceFreeDiskBytes } from './harness-provision.js';
import { createNodeRegistry } from './engine-layers.js';
import { cliName, detectClis } from './cli-runner.js';

export { checkNodeEligibility, loadBlueprints, workspaceFreeDiskBytes };
export { ensureSkills, installTool, probeAccount, validateBlueprints, wireLocal } from './harness-provision.js';
import { classifyTier } from './auto-router.js';
import { configuredCredit } from './dual-token-bank.js';
import { gatewayCatalog, quotaFamily } from './model-catalog.js';

export { createDualTokenBank } from './dual-token-bank.js';
export { gatewayCatalog, quotaFamily, selectCatalogModels } from './model-catalog.js';

export { planBatch };
export { classifyCapability, classifyIntent, classifyLane, classifyTier, engineDirective, nodeDirective, resolveIntent } from './auto-router.js';
export { answerFast, localModelOffload, resolveTier0, shouldOffloadToLocal } from './fast-answer.js';
export { auditExecutionTrail, formatTrailAudit } from './trail-auditor.js';
export { DESTRUCTIVE_SHELL_PATTERNS, checkPreTool, extractPreToolTargets, loadScarVetoes } from './steward-hook.js';
export { PROVENANCE_TAGS, checkProvenance, checkReplyClaims, parseProvenance, tagProvenance, verifyFiles } from './result-gate.js';
export { DEFAULT_PRIORITY_LIMITS, TIER_LABELS, canAdmitPriorityJob, scorePriority, sortQueueByPriority } from './priority.js';
export { dedupePromptBlocks } from './routing-context.js';
export { AUTONOMY_MODES, DEFAULT_AUTONOMY, assertDispatchAllowed, checkDispatch, loadProjectPolicies, projectAutonomy } from './autonomy-gate.js';
export { LANES, decompose, laneFor, planParallelSpawn, waves } from './front-door.js';
export { INLINE_DIFF_MAX_CHARS, REVIEW_TOOLS, buildReviewPacket, detectStuck, parseReview, pickReviewer, sizeDiff } from './diff-review.js';
export { JOB_STATES, MACHINES, createJobControlHandler, createJobControls } from './job-controls.js';
export { formatFrictionReport, repairFor, scanFriction, signatureOf } from './friction-scanner.js';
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
  validateNodeSpec,
} from './engine-layers.js';
export { setupProvider } from './provider-onboarding.js';
export {
  INNER_TOKEN_BANK_PROVIDERS,
  computeQuotaHeadroomFeed,
  effectiveQuotaPct,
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
      if (error.code !== 'EEXIST' && !(process.platform === 'win32' && error.code === 'EPERM')) throw error;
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

// API cooldowns use the shared ledger. Local CLI failures stay in process memory.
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
    const duration = Number.isFinite(ms) && ms >= 0 ? ms : 60_000;
    signInHolds.set(this.authKey(id), Date.now() + duration);
  }

  // The shared file serializes admissions across workers without holding a lock
  // during network calls. Only a completed run updates the durable winner.
  async bankCursor(role, operation) {
    if (!['fast', 'think'].includes(role)) throw new Error('Invalid bank');
    const file = this.file + '.' + role + '.json';
    return claim(file, async () => {
      const cursor = await readJson(file, {});
      const result = operation(cursor);
      await atomic(file, cursor);
      return result;
    }, { waitMs: 2000 });
  }

  async nextRoundRobinRank(bank, providers, role, estimate) {
    return this.bankCursor(role, cursor => {
      const first = bank.order(providers, role, estimate, cursor.admitted ?? cursor.completed)[0];
      if (first) cursor.admitted = first.id;
      return first;
    });
  }

  async recordTier(role, provider) {
    return this.bankCursor(role, cursor => {
      cursor.completed = provider.id;
      if (cursor.admitted === provider.id) delete cursor.admitted;
    });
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
  const usable = providers.filter(provider => accountState(provider) !== 'locked' && (!provider.optInOnly ||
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

export async function failover(providers, task, { ledger = new Ledger(), mode = 'auto', recipe, capability, engine = 'auto', pool, timeoutMs, tokenBank, agentic = false, scorecard = {}, headroom = [] } = {}) {
  const errors = [];
  const tried = new Set();
  let ordered = orderProviders(providers, { engine }).filter(p =>
    !p.held && !p.cooling && !p.limited &&
    (!agentic || (!isTextOnlyProvider(p) && (p.agentic === true || (p.type === 'cli' && p.agentic !== false)))) &&
    !scorecard[p.id]?.demoted && !scorecard[p.id]?.quarantined);
  let tier = route(task, mode);
  if (mode === 'auto' && tier === 'fast') {
    for (const pool of headroom) {
      const provider = ordered.find(p => p.id === pool.id);
      if (!provider || accountState(provider) !== 'active' || !shouldAutoPromoteThink([pool]) ||
          (provider.tiers && !provider.tiers.includes('think')) || quotaFamily(provider, 'think') !== pool.family ||
          !await ledger.available(provider.id) || !await ledger.available(pool.family)) continue;
      tier = 'think';
      break;
    }
  }
  if (engine === 'auto' || !engine) ordered = await preferCapability(ordered, capability, { tier, recipe, available: id => ledger.available(id) });
  const estimatedTokens = Buffer.byteLength(task) + (tier === 'fast' ? 512 : 2048);
  while (ordered.length) {
    let provider = ordered.shift();
    const managed = tokenBank && engine !== 'default-order' && provider.type === 'api';
    let settle;
    if (managed) {
      const state = accountState(provider);
      const candidates = [provider, ...ordered.filter(other => other.type === 'api' && accountState(other) === state)];
      const eligible = await Promise.all(candidates.map(async candidate =>
        !tried.has(candidate.id) && await ledger.available(quotaFamily(candidate, tier)) &&
        await ledger.available(candidate.id) && candidate));
      provider = ledger.nextRoundRobinRank
        ? await ledger.nextRoundRobinRank(tokenBank, eligible.filter(Boolean), tier, estimatedTokens)
        : tokenBank.order(eligible.filter(Boolean), tier, estimatedTokens)[0];
      if (!provider) {
        ordered = ordered.filter(other => !candidates.includes(other));
        continue;
      }
      ordered = [candidates[0], ...ordered].filter(other => other.id !== provider.id);
      settle = tokenBank.reserve(provider, estimatedTokens);
    }
    if (tried.has(provider.id) || (provider.tiers && !provider.tiers.includes(tier))) continue;
    tried.add(provider.id);
    const quota = managed ? quotaFamily(provider, tier) : provider.id;
    if (!managed && !await ledger.available(quota)) {
      errors.push(new Error(provider.id + ': cooldown or local sign-in hold'));
      continue;
    }
    try {
      if (provider.requiresRecipe && !recipe) throw Object.assign(new Error('Missing recipe'), { noUsage: true });
      const result = pool
        ? await pool.run(provider.id, provider.openWorker?.bind(provider), provider.run.bind(provider), task, tier, { recipe, timeoutMs, onUsage: settle })
        : await provider.run(task, tier, { recipe, timeoutMs, onUsage: settle });
      if (result == null || typeof result === 'string' && !result.trim()) {
        throw new Error('Empty reply');
      }
      if (managed) {
        tokenBank.recordTier?.(tier, provider);
        // Accounting errors must never replay a completed job.
        try { await ledger.recordTier?.(tier, provider); }
        catch (error) { return { provider: provider.id, result, accountingError: error.message }; }
      }
      return { provider: provider.id, result };
    } catch (error) {
      if (error.noUsage) settle?.(0);
      if (error.code === 'WORKER_DISPATCH_UNCERTAIN') throw error;
      errors.push(new Error(provider.id + ': ' + error.message, { cause: error }));
      if ([429, 503, 529].includes(error.status) || error.code === 'RATE_LIMITED') {
        if (provider.type === 'cli') ledger.signInRequired(provider.id, error.retryAfterMs);
        else await ledger.cooldown(quota, error.retryAfterMs ?? 60_000);
      } else if (error.status === 401 || error.code === 'SIGN_IN_REQUIRED') {
        if (provider.type === 'api') await ledger.cooldown(provider.id, 60_000);
        else ledger.signInRequired(provider.id);
      }
    }
  }
  throw new AggregateError(errors, `All providers failed (${tier}): ${errors.map(error => error.message).join('; ')}`);
}

const isPc = node => ['local', 'pc'].includes(node.kind);

export async function schedule(nodes, job, mode = 'auto', { queue, heavyLoadCap, lightLoadCap, blueprints } = {}) {
  const selected = job.engine && !['auto', 'default-order', 'inference'].includes(job.engine) ? job.engine : null;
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
    const cliNames = health.capabilities?.clis;
    const apiNames = health.capabilities?.providers;
    const eligibleClis = Array.isArray(cliNames) && blueprints
      ? cliNames.filter(name => !blueprints[name] || checkNodeEligibility(node, blueprints[name], health).eligible)
      : null;
    const selectedBlueprint = job.blueprint ?? (selected && blueprints?.[selected]);
    const selectedBlocked = selectedBlueprint && !checkNodeEligibility(node, selectedBlueprint, health).eligible;
    const requiresCli = job.engine !== 'inference' && (selected || job.mode === 'think' ||
      Array.isArray(apiNames) && !apiNames.length);
    const missingCli = job.engine !== 'inference' && (selected && Array.isArray(cliNames) && !cliNames.includes(selected) ||
      !selected && requiresCli && eligibleClis && !eligibleClis.length);
    const missingInference = job.engine === 'inference' && Array.isArray(apiNames) && !apiNames.length;
    if (health.freeBytes < Math.max(job.ramBytes || 0, isPc(node) ? DESKTOP_RAM_FLOOR_BYTES : 0) || health.running >= capacity || loadExceeded ||
        selectedBlocked || missingCli || missingInference) {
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
export function localNode({
  id = 'pc-a', tags = [], concurrency = 1, heavyLoadCap, lightLoadCap,
  workspace = process.env.WORKSPACE || process.cwd(),
} = {}) {
  let running = 0;
  return {
    id, kind: 'local', tags, concurrency,
    ...(Number.isFinite(heavyLoadCap) && { heavyLoadCap }),
    ...(Number.isFinite(lightLoadCap) && { lightLoadCap }),
    health: async () => ({
      healthy: true,
      freeBytes: os.freemem(),
      freeDiskBytes: await workspaceFreeDiskBytes(workspace),
      capabilities: {
        clis: (await detectClis()).map(cli => cliName(cli.name)),
        providers: configuredProviders().map(provider => provider.id),
      },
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
        return await job.run(workspace);
      } finally {
        running--;
      }
    },
  };
}
export async function loadEnv(file='.env') { let text; try{text=await fs.readFile(file,'utf8');}catch(e){if(e.code==='ENOENT')return;throw e;} for(const line of text.split(/\r?\n/)){const m=line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);if(m && process.env[m[1]]===undefined) process.env[m[1]]=m[2].startsWith('"') ? JSON.parse(m[2]) : m[2].replace(/^(')(.*)\1$/,'$2');} }
const compatibleUrls = new Map([
  ['cloudflare_ai', null],
  ['nvidia', 'https://integrate.api.nvidia.com/v1'],
  ['openrouter', 'https://openrouter.ai/api/v1'],
  ['groq', 'https://api.groq.com/openai/v1'],
  ['sambanova', 'https://api.sambanova.ai/v1'],
  ['openai-compatible', null],
  ['cloud-node', null],
  ['vercel-gateway', 'https://ai-gateway.vercel.sh/v1'],
]);

function retryAfterMs(value, now = Date.now()) {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const duration = Number(value) * 1000;
    return Number.isSafeInteger(duration) && Number.isSafeInteger(now + duration) ? duration : undefined;
  }
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return undefined;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && new Date(stamp).toUTCString() === value ? Math.max(0, stamp - now) : undefined;
}

function readText(items) {
  return items?.filter(item => typeof item?.text === 'string').map(item => item.text).join('');
}

export function apiProvider({ id, accountId = id, key, fastModel, thinkModel, baseUrl, discover = false,
  freeCredit, quotaFamilies, telemetry, agentic = false, policyEnv = process.env, ownerLocked, owner_locked = ownerLocked, subscription_policy, subscription_status, state, fetcher = globalThis.fetch, timeoutMs = 120_000 }) {
  const models = { fast: fastModel, think: thinkModel };
  const ollama = id === 'ollama';
  const base = baseUrl || (id === 'openai' && 'https://api.openai.com/v1') || compatibleUrls.get(id) || (ollama && 'http://127.0.0.1:11434/api/generate');
  const ollamaRoot = ollama && base.replace(/\/+$/, '').replace(/\/api\/(?:generate|chat|tags)$/, '');
  const catalogUrl = base && (ollama ? ollamaRoot + '/api/tags' : base.replace(/\/+$/, '') + '/models');
  const canDiscover = Boolean(discover && catalogUrl);
  let catalog;
  const tiers = ['fast', 'think'].filter(role => models[role] || canDiscover);
  return {
    id: accountId, owner_locked, subscription_policy, subscription_status, state, tiers, type: 'api', dynamic_models: canDiscover,
    agentic: agentic && !['groq', 'cloudflare_ai'].includes(id), families: models, freeCredit, quotaFamilies,
    async run(prompt, tier, { timeoutMs: requestTimeout, history = [], json = false, onUsage } = {}) {
      if (accountState({ owner_locked, subscription_policy, subscription_status, state }) === 'locked' || accountState(this ?? {}) === 'locked') throw Object.assign(new Error('Account locked'), { noUsage: true });
      if (inferenceStates(policyEnv)[id] === "off") throw Object.assign(new Error("Disabled by inference policy"), { noUsage: true });
      let model = models[tier];
      if (!model && canDiscover) {
        try {
          catalog ??= gatewayCatalog({ url: catalogUrl, key, telemetry, ollama, fetcher });
          model = (await catalog())[tier];
        } catch (error) {
          throw Object.assign(error, { noUsage: true });
        }
      }
      if (!model) throw Object.assign(new Error('No model available for this tier'), { noUsage: true });
      if (prefixes.has(id)) validateModel(policyEnv, id, model, canDiscover ? { [tier]: model } : models);
      const headers = { 'content-type': 'application/json' };
      const messages = [...history.map(message =>
        id === 'cloudflare_ai' && message.tool_calls && message.content === null
          ? { ...message, content: '' } : message), { role: 'user', content: prompt }];
      let url, body, read;
      if (compatibleUrls.has(id)) {
        if (!base) throw new Error('Missing OpenAI-compatible base URL');
        url = base.replace(/\/+$/, '') + '/chat/completions';
        headers.authorization = `Bearer ${key}`;
        body = { model, messages, stream: false };
        if (id === 'nvidia' && json) {
          body.response_format = { type: 'json_object' };
          body.chat_template_kwargs = { enable_thinking: false };
        }
        read = data => data.choices?.[0]?.message?.content;
      } else if (id === 'openai') {
        url = baseUrl || 'https://api.openai.com/v1/responses';
        headers.authorization = `Bearer ${key}`;
        body = { model, input: prompt };
        read = data => typeof data.output_text === 'string' ? data.output_text
          : readText(data.output?.flatMap(item => item?.content ?? []));
      } else if (id === 'anthropic') {
        url = baseUrl || 'https://api.anthropic.com/v1/messages';
        headers['x-api-key'] = key;
        headers['anthropic-version'] = '2023-06-01';
        body = { model, max_tokens: 2048, messages };
        read = data => readText(data.content);
      } else if (id === 'gemini') {
        const base = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
        url = `${base.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent`;
        headers['x-goog-api-key'] = key;
        body = { contents: [{ parts: [{ text: prompt }] }] };
        read = data => readText(data.candidates?.[0]?.content?.parts);
      } else if (id === 'ollama') {
        url = ollamaRoot + '/api/generate';
        body = { model, prompt, stream: false };
        read = data => data.response;
      } else {
        throw new Error('Unsupported provider');
      }
      const endpoint = new URL(url);
      if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
        throw new Error('Invalid inference endpoint');
      }
      const response = await fetcher(endpoint.href, { method: 'POST', headers, redirect: 'error',
        body: JSON.stringify(body), signal: AbortSignal.timeout(requestTimeout ?? timeoutMs) });
      if (!response.ok) {
        throw Object.assign(new Error(`HTTP ${response.status}`), {
          status: response.status, noUsage: [400, 401, 403, 404, 429].includes(response.status),
          retryAfterMs: retryAfterMs(response.headers.get('retry-after')),
        });
      }
      let data;
      try { data = await response.json(); }
      catch (error) {
        if (error instanceof SyntaxError) throw new Error('Malformed inference JSON');
        throw error;
      }
      let reply;
      if (data && typeof data === 'object' && !data.error) {
        try { reply = read(data); } catch { /* Invalid provider response shape. */ }
      }
      const usage = data?.usage;
      const usedTokens = usage?.total_tokens ?? (ollama
        ? data?.prompt_eval_count + data?.eval_count
        : usage?.input_tokens + usage?.output_tokens);
      if (Number.isSafeInteger(usedTokens) && usedTokens >= 0) onUsage?.(usedTokens);
      if (typeof reply !== 'string' || !reply.trim()) throw new Error('Empty or malformed inference reply');
      return reply;
    },
  };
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
        signal: AbortSignal.timeout(Number.isInteger(job.timeoutMs) && job.timeoutMs <= 3600_000
          ? Math.max(300_000, job.timeoutMs + 5000) : 300_000),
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
export function configuredProviders(env = process.env, { fetcher = globalThis.fetch } = {}) {
  const states = inferenceStates(env);
  const providers = [...prefixes].filter(([id]) => id !== 'ollama' && states[id] !== 'off').flatMap(([id, prefix]) => {
    const key = env[`${prefix}_API_KEY`]?.trim();
    const fastModel = env[`${prefix}_FAST_MODEL`]?.trim();
    const thinkModel = env[`${prefix}_THINK_MODEL`]?.trim();
    const baseUrl = env[`${prefix}_BASE_URL`]?.trim();
    if (!key || (['openai-compatible', 'cloud-node', 'cloudflare_ai'].includes(id) && !baseUrl) ||
        (!fastModel && !thinkModel && env[`${prefix}_DISCOVER_MODELS`] === '0')) return [];
    if (!fastModel && !thinkModel && ['anthropic', 'gemini'].includes(id)) return [];
    return [apiProvider({ id, policyEnv: env, key, fastModel, thinkModel, baseUrl, fetcher,
      discover: (compatibleUrls.has(id) || id === 'openai') && (env[`${prefix}_DISCOVER_MODELS`] === '1' ||
        (!fastModel && !thinkModel && env[`${prefix}_DISCOVER_MODELS`] !== '0')),
      freeCredit: configuredCredit(env, prefix),
    })];
  });
  if (env.OLLAMA_MODEL || env.OLLAMA_URL || env.OLLAMA_DISCOVER_MODELS === '1') {
    providers.push(apiProvider({ id: "ollama", policyEnv: env, fastModel: env.OLLAMA_MODEL,
      thinkModel: env.OLLAMA_THINK_MODEL ?? env.OLLAMA_MODEL, baseUrl: env.OLLAMA_URL, fetcher,
      discover: env.OLLAMA_DISCOVER_MODELS === '1' || (!env.OLLAMA_MODEL && env.OLLAMA_DISCOVER_MODELS !== '0') }));
  }
  return providers.filter(p => states[p.id] !== 'off')
    .map(p => Object.assign(p, { state: states[p.id] ?? p.state }))
    .sort((a, b) => Number(a.state === 'reserve') - Number(b.state === 'reserve'));
}

export async function registerNode(action, id, patch, { file = process.env.NODES_CONFIG || 'nodes.json' } = {}) {
  if (!['add', 'edit'].includes(action)) throw new Error('Node action must be add or edit');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || (patch.id !== undefined && patch.id !== id)) {
    throw new Error('Node spec must be an object with the requested id');
  }
  return claim(path.resolve(file), async () => {
    const registry = await loadNodeRegistry(file);
    const node = action === 'add' ? registry.add({ ...patch, id }) : registry.edit(id, patch);
    await atomic(file, registry.list());
    return node;
  }, { waitMs: 2000 });
}

async function loadNodeRegistry(file) {
  const configs = await readJson(file, []);
  if (!Array.isArray(configs)) throw new Error('Node configuration must be an array');
  return createNodeRegistry(configs, { demo: false });
}

export async function loadNodes(file = process.env.NODES_CONFIG || 'nodes.json') {
  const registry = await loadNodeRegistry(file);
  return registry.list().map(config => {
    const { token, tokenEnv, ...node } = config;
    return { ...node, ...(node.kind === 'local' ? localNode(node) : remoteNode({ ...node, token: tokenEnv ? process.env[tokenEnv] : token })) };
  });
}

export async function runSharedWatch(file, observations, now = Date.now()) {
  return claim(path.resolve(file), async () => {
    const accounts = await readJson(file);
    const next = sharedWatch(accounts, observations, now);
    const changed = next.filter((account, index) => account !== accounts[index]).length;
    if (changed) await atomic(file, next);
    return { changed };
  }, { waitMs: 2000 });
}

export function shouldAutoPromoteThink(pools) {
  return pools.some(pool => accountState(pool) === 'active' && pool.role === 'think' &&
    pool.family && pool.family === pool.quotaFamily && !pool.held && !pool.cooling &&
    !pool.limited && Number.isFinite(pool.remainingPct) && pool.remainingPct >= 40);
}
