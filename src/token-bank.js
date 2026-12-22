/**
 * OpenCode Inner Token Bank (13 providers / 27 models) + Live Quota Headroom Feed
 * for the Level 1-4 Adaptive Swarm Ladder.
 *
 * Sanitized portable reference implementation derived from MKM's production
 * mkm-opencode-router.cjs and mkm-civilization.cjs routing logic.
 */

const HALF_LIFE_MS = 14 * 86_400_000;
const QUARANTINE_CONSECUTIVE_FAILS = 3;
const QUARANTINE_TTL_MS = 6 * 3_600_000;

export const INNER_TOKEN_BANK_PROVIDERS = Object.freeze({
  groq: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'Groq Free Tier',
    models: Object.freeze([
      { id: 'groq/openai/gpt-oss-120b', tier: 'fast', quality: 'high', tools: true, usdPer1M: 0 },
      { id: 'groq/qwen/qwen3.8-27b', tier: 'fast', quality: 'medium', tools: true, usdPer1M: 0 },
      { id: 'groq/openai/gpt-oss-20b', tier: 'fast', quality: 'low', tools: false, usdPer1M: 0 },
    ]),
  }),
  google: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'Google AI Studio Free Tier',
    models: Object.freeze([
      { id: 'google/gemini-3.5-flash-lite', tier: 'fast', quality: 'medium', tools: true, usdPer1M: 0 },
    ]),
  }),
  cloudflare_ai: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'Cloudflare Workers AI',
    models: Object.freeze([
      { id: 'cloudflare_ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast', tier: 'fast', quality: 'high', tools: true, usdPer1M: 0 },
      { id: 'cloudflare_ai/@cf/qwen/qwen2.5-coder-32b-instruct', tier: 'fast', quality: 'high', tools: true, usdPer1M: 0 },
    ]),
  }),
  openrouter: Object.freeze({
    tier: 1,
    costClass: 'free_and_capped_reserve',
    name: 'OpenRouter (Free + Capped Reserve)',
    models: Object.freeze([
      { id: 'openrouter/openrouter/free', tier: 'fast', quality: 'medium', tools: false, usdPer1M: 0 },
      { id: 'openrouter_budget/deepseek/deepseek-v4-flash', tier: 'fast', quality: 'high', tools: true, usdPer1M: 0.14 },
      { id: 'openrouter_budget/amazon/nova-lite-v1', tier: 'fast', quality: 'medium', tools: true, usdPer1M: 0.12 },
      { id: 'openrouter_budget/deepseek/deepseek-v3.2', tier: 'think', quality: 'frontier', tools: true, usdPer1M: 0.55 },
      { id: 'openrouter_budget/qwen/qwen3-coder', tier: 'think', quality: 'frontier', tools: true, usdPer1M: 0.50 },
    ]),
  }),
  sambanova: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'SambaNova Free Tier',
    models: Object.freeze([
      { id: 'sambanova/gpt-oss-120b', tier: 'fast', quality: 'high', tools: true, usdPer1M: 0 },
      { id: 'sambanova/gemma-4-31B-it', tier: 'fast', quality: 'medium', tools: false, usdPer1M: 0 },
    ]),
  }),
  cerebras: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'Cerebras Free Tier',
    models: Object.freeze([
      { id: 'cerebras/llama-3.3-70b', tier: 'fast', quality: 'medium', tools: false, usdPer1M: 0 },
    ]),
  }),
  huggingface: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'Hugging Face Inference Router',
    models: Object.freeze([
      { id: 'huggingface/Qwen/Qwen2.5-Coder-32B-Instruct', tier: 'fast', quality: 'medium', tools: false, usdPer1M: 0 },
    ]),
  }),
  nvidia: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'NVIDIA NIM Inference',
    models: Object.freeze([
      { id: 'nvidia/meta/llama-3.3-70b-instruct', tier: 'fast', quality: 'high', tools: true, usdPer1M: 0 },
      { id: 'nvidia/qwen/qwen2.5-coder-32b-instruct', tier: 'fast', quality: 'high', tools: true, usdPer1M: 0 },
    ]),
  }),
  requesty: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'Requesty Multi-Model Router',
    models: Object.freeze([
      { id: 'requesty/smart/fast', tier: 'fast', quality: 'medium', tools: true, usdPer1M: 0 },
    ]),
  }),
  sarvam: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'Sarvam AI Inference',
    models: Object.freeze([
      { id: 'sarvam/sarvam-m', tier: 'fast', quality: 'medium', tools: false, usdPer1M: 0 },
    ]),
  }),
  github: Object.freeze({
    tier: 1,
    costClass: 'free',
    name: 'GitHub Models Free Tier',
    models: Object.freeze([
      { id: 'github/openai/gpt-4o-mini', tier: 'fast', quality: 'low', tools: false, usdPer1M: 0 },
    ]),
  }),
  ollama: Object.freeze({
    tier: 1,
    costClass: 'local',
    name: 'Local Ollama (Open-Weight)',
    models: Object.freeze([
      { id: 'ollama/qwen3:8b', tier: 'fast', quality: 'low', tools: false, usdPer1M: 0 },
    ]),
  }),
  vercel_gateway: Object.freeze({
    tier: 2,
    costClass: 'gateway_free_credit',
    name: 'Vercel AI Gateway (Monthly Free Credit)',
    models: Object.freeze([
      { id: 'vercel_gateway/deepseek/deepseek-v4.1-flash', tier: 'fast', quality: 'high', tools: true, usdPer1M: 0.14 },
      { id: 'vercel_gateway/amazon/nova-2-lite', tier: 'fast', quality: 'medium', tools: true, usdPer1M: 0.12 },
      { id: 'vercel_gateway/meta/llama-4-scout', tier: 'fast', quality: 'medium', tools: true, usdPer1M: 0.15 },
      { id: 'vercel_gateway/deepseek/deepseek-v3.2', tier: 'think', quality: 'frontier', tools: true, usdPer1M: 0.55 },
      { id: 'vercel_gateway/alibaba/qwen3-coder-next', tier: 'think', quality: 'frontier', tools: true, usdPer1M: 0.60 },
      { id: 'vercel_gateway/alibaba/qwen3.7-plus', tier: 'think', quality: 'frontier', tools: true, usdPer1M: 0.80 },
    ]),
  }),
});

export function summarizeInnerTokenBank() {
  const providerIds = Object.keys(INNER_TOKEN_BANK_PROVIDERS);
  const models = providerIds.flatMap(providerId =>
    INNER_TOKEN_BANK_PROVIDERS[providerId].models.map(m => ({
      ...m,
      provider: providerId,
      providerTier: INNER_TOKEN_BANK_PROVIDERS[providerId].tier,
      costClass: INNER_TOKEN_BANK_PROVIDERS[providerId].costClass,
    })),
  );
  return {
    providerCount: providerIds.length,
    modelCount: models.length,
    providers: providerIds,
    models,
  };
}

export function scoreInnerTokenBankTelemetry(events = [], { now = Date.now() } = {}) {
  const byModel = new Map();
  for (const ev of events) {
    if (!ev?.model) continue;
    const ageMs = Math.max(0, now - (Number(ev.at) || now));
    const weight = Math.pow(0.5, ageMs / HALF_LIFE_MS);
    const cur = byModel.get(ev.model) || {
      model: ev.model,
      weightedTotal: 0,
      weightedOk: 0,
      consecutiveFails: 0,
      lastFailAt: 0,
    };
    cur.weightedTotal += weight;
    if (ev.ok) {
      cur.weightedOk += weight;
      cur.consecutiveFails = 0;
    } else {
      cur.consecutiveFails += 1;
      cur.lastFailAt = Math.max(cur.lastFailAt, Number(ev.at) || now);
    }
    byModel.set(ev.model, cur);
  }
  const scorecard = {};
  for (const [model, row] of byModel.entries()) {
    const quarantined = row.consecutiveFails >= QUARANTINE_CONSECUTIVE_FAILS && (now - row.lastFailAt) < QUARANTINE_TTL_MS;
    scorecard[model] = {
      passRatePct: row.weightedTotal > 0 ? Math.round((row.weightedOk / row.weightedTotal) * 100) : 100,
      consecutiveFails: row.consecutiveFails,
      quarantined,
    };
  }
  return scorecard;
}

export function selectInnerTokenBankRoute({
  profile = 'stateless_fast',
  requireTools = false,
  freeOnly = false,
  configuredProviders = null,
  events = [],
  now = Date.now(),
} = {}) {
  const { models } = summarizeInnerTokenBank();
  const scorecard = scoreInnerTokenBankTelemetry(events, { now });
  const allowed = configuredProviders ? new Set(configuredProviders) : null;

  const filtered = models.filter(m => {
    if (allowed && !allowed.has(m.provider)) return false;
    if (requireTools && !m.tools) return false;
    if (freeOnly && m.usdPer1M > 0) return false;
    if (profile === 'heavy_code' && m.quality === 'low') return false;
    if (scorecard[m.id]?.quarantined) return false;
    return true;
  });

  const qualityRank = { frontier: 0, high: 1, medium: 2, low: 3 };
  filtered.sort((a, b) => {
    if (profile === 'heavy_code') {
      return (qualityRank[a.quality] - qualityRank[b.quality]) || (a.usdPer1M - b.usdPer1M);
    }
    return (a.usdPer1M - b.usdPer1M) || (qualityRank[a.quality] - qualityRank[b.quality]);
  });

  const healthyRatio = models.length ? filtered.length / models.length : 0;
  const pressureMode = healthyRatio >= 0.5 ? 'abundant' : healthyRatio >= 0.2 ? 'tight' : 'scarcity';

  return {
    profile,
    pressureMode,
    candidates: filtered.map(m => m.id),
    selected: filtered[0]?.id || null,
    scorecard,
  };
}

/**
 * Live Quota Headroom Feed for the Level 1-4 Adaptive Swarm Ladder.
 */
export function computeQuotaHeadroomFeed(accounts = [], { now = Date.now() } = {}) {
  const eligible = accounts.filter(acc => {
    const state = String(acc?.state || 'active').toLowerCase();
    if (state === 'off' || state === 'locked' || acc?.expired || acc?.pendingSignIn || acc?.limited) return false;
    if (acc?.provider === 'ollama' || acc?.family === 'local_open_weight') return false;
    return Number.isFinite(acc?.quotaPct) && acc.quotaPct > 0;
  });

  const maxPoolPct = eligible.length
    ? Math.round(Math.max(...eligible.map(a => Number(a.quotaPct) || 0)))
    : 0;
  const headroomTier = maxPoolPct >= 40 ? 'high' : maxPoolPct >= 20 ? 'moderate' : 'low';
  const maxAllowedLevel = headroomTier === 'low' ? 1 : 4;

  return {
    observedAt: now,
    eligiblePools: eligible.length,
    maxPoolPct,
    headroomTier,
    maxAllowedLevel,
    canRunMiniCivilization: maxPoolPct >= 20,
    canRunDeepSolver: maxPoolPct >= 20,
    deepSolverCompressed: headroomTier === 'moderate',
  };
}

const DEEP_SOLVER_RX = /\b(prove|proof|formal\s+verification|math|algorithm|optimize|optimise|root\s+cause|race\s+condition|deadlock|architecture\s+trade-?offs?)\b/i;
const MINI_CIV_RX = /\b(strategy|strategic|trade-?off|compare\s+options|venture|debate|council|adversarial|versus|vs\.?)\b/i;
const PARALLEL_RX = /\b(parallel|tracks|workstreams|fan-?out|across\s+nodes|split\s+into)\b/i;

export function selectAdaptiveSwarmLevel(prompt, { accounts = [], headroom = null } = {}) {
  const text = String(prompt || '').trim();
  const feed = headroom || computeQuotaHeadroomFeed(accounts);

  let requestedLevel = 1;
  let mode = 'single_fast';
  let roles = ['orchestrator'];
  let maxRounds = 1;
  let reason = 'Focused single-scope request; Level 1 single Fast maximizes Token Bank ROI.';

  if (DEEP_SOLVER_RX.test(text)) {
    requestedLevel = 4;
    mode = 'deep_solver_swarm';
    const high = feed.headroomTier === 'high';
    roles = ['solver_analytical', ...(high ? ['solver_lateral'] : []), 'solver_empirical', 'adversarial_verifier'];
    maxRounds = high ? 2 : 1;
    reason = high
      ? 'Frontier technical problem with high quota headroom (>=40%); launching full Level 4 Deep Solver Swarm.'
      : 'Frontier technical problem with moderate quota headroom (20-39%); launching compressed Level 4 Deep Solver.';
  } else if (MINI_CIV_RX.test(text) && text.length >= 45) {
    requestedLevel = 3;
    mode = 'mini_civilization';
    roles = ['advocate', 'skeptic', 'operator', 'synthesizer'];
    maxRounds = 2;
    reason = 'Multi-angle strategy or architecture dilemma warrants Level 3 bounded adversarial synthesis.';
  } else if (PARALLEL_RX.test(text)) {
    requestedLevel = 2;
    mode = 'parallel_swarm';
    roles = ['worker_1', 'worker_2', 'worker_3', 'worker_4'];
    maxRounds = 1;
    reason = 'Disjoint parallel tracks detected; launching Level 2 parallel workers.';
  }

  let downgraded = false;
  let level = requestedLevel;
  if ((requestedLevel === 3 || requestedLevel === 4) && feed.maxPoolPct < 20) {
    downgraded = true;
    level = 1;
    mode = 'single_fast';
    roles = ['orchestrator'];
    maxRounds = 1;
    reason = `Auto-downgraded Level ${requestedLevel} to Level 1 (single_fast) because max active subscription pool is ${feed.maxPoolPct}% (<20% floor).`;
  }

  return {
    level,
    requestedLevel,
    mode,
    roles,
    maxRounds,
    downgraded,
    headroom: feed,
    reason,
  };
}
