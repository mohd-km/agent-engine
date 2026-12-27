import { accountState, poolHeadroomPct, selectBestAccount } from './account-policy.js';

/**
 * Execution-tier routing. Callers state how much thinking a job needs (a tier),
 * never which model to run. The model for a tier is resolved at dispatch time
 * from the live provider catalog through an injected resolver.
 */
export const EXECUTION_TIERS = Object.freeze(['t0_deterministic', 't1_fast', 't2_think']);
const TIER_MODE = Object.freeze({ t0_deterministic: null, t1_fast: 'fast', t2_think: 'think' });
const MODE_TIER = Object.freeze({ fast: 't1_fast', think: 't2_think' });

/** A desktop node must keep this much memory free after a job is placed on it. */
export const DESKTOP_RAM_FLOOR_BYTES = 2 * 1024 ** 3;
/** Active accounts below this headroom hand work to a reserve account. */
export const DEFAULT_SPILLOVER_FLOOR_PCT = 10;

const AGENTIC_CAPABILITIES = new Set(['code', 'code_heavy', 'browser', 'repo', 'shell', 'write', 'tools']);

export function normalizeExecutionTier(value, fallback = 't1_fast') {
  if (value == null || value === '') return fallback;
  const tier = String(value).trim().toLowerCase();
  if (EXECUTION_TIERS.includes(tier)) return tier;
  if (MODE_TIER[tier]) return MODE_TIER[tier];
  throw new Error(`Invalid execution tier: ${value}`);
}

/** The model mode a tier maps to. Tier 0 needs no model at all. */
export function modeForTier(tier) {
  return TIER_MODE[normalizeExecutionTier(tier)];
}

/** Text-only providers are stateless text endpoints with no file, shell or browser tools. */
export function isTextOnlyProvider(provider) {
  if (!provider) return false;
  if (provider.textOnly === true || provider.text_only === true) return true;
  return provider.agentic === false && provider.type !== 'cli';
}

/** True when the job writes files, edits code, drives a browser or calls tools. */
export function requiresAgentic(job = {}) {
  return job.agentic === true || job.write === true || job.browser === true || job.tools === true ||
    AGENTIC_CAPABILITIES.has(String(job.capability ?? '').toLowerCase());
}

export function eligibleForJob(provider, job = {}, { now = Date.now() } = {}) {
  const state = accountState(provider, now);
  if (state === 'locked') return { ok: false, reason: 'locked' };
  if (provider.held || provider.cooling || provider.limited) return { ok: false, reason: 'cooling' };
  if (requiresAgentic(job) && isTextOnlyProvider(provider)) return { ok: false, reason: 'text_only' };
  const mode = modeForTier(job.execution_tier ?? job.tier);
  if (mode && provider.tiers && !provider.tiers.includes(mode)) return { ok: false, reason: 'tier_unsupported' };
  return { ok: true, state };
}

/**
 * Pre-spawn quota pulse. Asks `probe(account)` for a fresh reading right before a
 * job starts. A slow or failing probe keeps the last known reading and is flagged stale.
 */
export async function pulseQuota(accounts, probe, { timeoutMs = 2_000 } = {}) {
  if (typeof probe !== 'function') return accounts.map(account => ({ ...account, pulse: 'skipped' }));
  return Promise.all(accounts.map(async account => {
    let timer;
    try {
      const fresh = await Promise.race([
        Promise.resolve(probe(account)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('probe timeout')), timeoutMs); }),
      ]);
      return { ...account, ...(fresh && typeof fresh === 'object' ? fresh : {}), pulse: 'fresh' };
    } catch {
      return { ...account, pulse: 'stale' };
    } finally {
      clearTimeout(timer);
    }
  }));
}

/**
 * Choose a provider for a job by tier. Active accounts with headroom go first.
 * When every active account is below the floor, work spills over to a reserve account.
 */
export async function selectForTier(providers, job = {}, {
  probe, resolveModel, now = Date.now(), floorPct = DEFAULT_SPILLOVER_FLOOR_PCT, timeoutMs,
} = {}) {
  const tier = normalizeExecutionTier(job.execution_tier ?? job.tier);
  const mode = TIER_MODE[tier];
  if (!mode) return { tier, mode, deterministic: true, provider: null, model: null, spilled: false, skipped: [] };
  const skipped = [];
  const eligible = [];
  for (const provider of providers) {
    const verdict = eligibleForJob(provider, { ...job, execution_tier: tier }, { now });
    if (verdict.ok) eligible.push(provider); else skipped.push({ id: provider.id, reason: verdict.reason });
  }
  const pulsed = await pulseQuota(eligible, probe, { timeoutMs });
  const headroom = account => poolHeadroomPct(account, now);
  const roomy = pulsed.filter(a => accountState(a, now) === 'active' && !(headroom(a) !== null && headroom(a) < floorPct));
  let pick = selectBestAccount(roomy, { now });
  let spilled = false;
  if (!pick.account) {
    const reserve = pulsed.filter(a => accountState(a, now) === 'reserve');
    pick = selectBestAccount(reserve, { now, confirmReserve: true });
    spilled = Boolean(pick.account);
  }
  if (!pick.account) {
    pick = selectBestAccount(pulsed.filter(a => accountState(a, now) === 'active'), { now });
  }
  if (!pick.account) return { tier, mode, provider: null, model: null, spilled: false, blocked: true, reason: pick.reason ?? 'No eligible account', skipped };
  const model = resolveModel ? await resolveModel(pick.account, mode) : null;
  return { tier, mode, provider: pick.account, model, spilled, pulse: pick.account.pulse, skipped };
}
