import { accountState } from './account-policy.js';

const HALF_LIFE_MS = 14 * 86_400_000;
const QUARANTINE_CONSECUTIVE_FAILS = 3;
const QUARANTINE_TTL_MS = 6 * 3_600_000;

export const INNER_TOKEN_BANK_PROVIDERS = Object.freeze({
  opencode: { dynamic_models: true, agentic: true },
  vercel_gateway: { dynamic_models: true, agentic: true },
  openrouter_budget: { dynamic_models: true, agentic: true },
  groq: { dynamic_models: true, agentic: false },
  cloudflare_ai: { dynamic_models: true, agentic: false },
});

export function summarizeInnerTokenBank(catalog = {}) {
  const providerIds = [...new Set([...Object.keys(INNER_TOKEN_BANK_PROVIDERS), ...Object.keys(catalog)])];
  const models = providerIds.flatMap(provider => (catalog[provider] ?? []).map(model => ({
    ...model, provider,
    agentic: INNER_TOKEN_BANK_PROVIDERS[provider]?.agentic !== false && model.agentic === true,
  })));
  return { providerCount: providerIds.length, modelCount: models.length, providers: providerIds, models };
}

export function scoreInnerTokenBankTelemetry(events = [], { now = Date.now() } = {}) {
  const byModel = new Map();
  for (const ev of events) {
    if (!ev?.model) continue;
    const ageMs = Math.max(0, now - (Number(ev.at) || now));
    const weight = Math.pow(0.5, ageMs / HALF_LIFE_MS);
    const cur = byModel.get(ev.model) || {
      model: ev.model,
      runs: 0, clean: 0, weightedTotal: 0,
      weightedOk: 0,
      consecutiveFails: 0,
      lastFailAt: 0,
    };
    cur.runs++;
    if (ev.ok && ev.firstPass !== false && !ev.retries) cur.clean++;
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
      cleanFirstPassPct: 100 * row.clean / row.runs,
      demoted: row.clean / row.runs < 0.85,
      quarantined,
    };
  }
  return scorecard;
}

export function selectInnerTokenBankRoute({
  profile = 'stateless_fast',
  catalog = {},
  requireTools = false,
  freeOnly = false,
  configuredProviders = null,
  events = [],
  now = Date.now(),
} = {}) {
  const { models } = summarizeInnerTokenBank(catalog);
  const scorecard = scoreInnerTokenBankTelemetry(events, { now });
  const allowed = configuredProviders ? new Set(configuredProviders) : null;

  const filtered = models.filter(m => {
    if (allowed && !allowed.has(m.provider)) return false;
    if ((requireTools || profile === 'heavy_code') && (!m.tools || !m.agentic)) return false;
    if (freeOnly && m.usdPer1M > 0) return false;
    if (profile === 'heavy_code' && m.quality === 'low') return false;
    if (scorecard[m.id]?.demoted || scorecard[m.id]?.quarantined) return false;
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

function windowRemainingPct(win, now) {
  if (!win || typeof win !== 'object') return null;
  const resetMs = Number(win.resetMs) || (win.resetTime ? Date.parse(win.resetTime) : 0);
  if (Number.isFinite(resetMs) && resetMs > 0 && resetMs <= now) return 100;
  if (win.disabled) return 0;
  const raw = win.remainingPct ?? win.quotaPct;
  return Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null;
}

/**
 * Compute effective remaining quota percentage using min(5h, weekly) when dual-window
 * readings are present, so a refreshed 5-hour window never masks a low or exhausted weekly limit.
 */
export function effectiveQuotaPct(quota, now = Date.now()) {
  if (!quota || typeof quota !== 'object') return null;
  if (quota.weekly || quota.fiveHour) {
    const w = windowRemainingPct(quota.weekly, now);
    const f = windowRemainingPct(quota.fiveHour, now);
    if (w !== null && f !== null) return Math.min(w, f);
    return w !== null ? w : f;
  }
  const resetMs = Number(quota.resetMs) || (quota.resetTime ? Date.parse(quota.resetTime) : 0);
  if (Number.isFinite(resetMs) && resetMs > 0 && resetMs <= now) return 100;
  const raw = quota.quotaPct ?? quota.remainingPct;
  return Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null;
}

/**
 * Live Quota Headroom Feed for the Level 1-4 Adaptive Swarm Ladder.
 */
export function computeQuotaHeadroomFeed(accounts = [], { now = Date.now() } = {}) {
  const eligible = accounts
    .filter(acc => {
      if (accountState(acc, now) !== 'active' || acc.limited || acc.held || acc.cooling) return false;
      if (acc?.provider === 'ollama' || acc?.family === 'local_open_weight') return false;
      const pct = effectiveQuotaPct(acc, now);
      return Number.isFinite(pct) && pct > 0;
    })
    .map(acc => ({ acc, pct: effectiveQuotaPct(acc, now) }));

  const maxPoolPct = eligible.length
    ? Math.round(Math.max(...eligible.map(x => x.pct)))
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
