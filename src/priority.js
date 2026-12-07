/**
 * 5-signal queue prioritisation and anti-starvation model.
 *
 * Signals:
 *   1. Fast Express Lane (SJF): Tier-0, local open-weight, simple text, or fast read-only lookups.
 *   2. Interactive vs Background Base Tier: P0 (urgent), P1 (interactive), P2 (batch), P3 (background).
 *   3. Urgency / Defer Cues: explicit urgency promotes to P0; explicit defer demotes to P3.
 *   4. Critical-Path Unblocking: jobs that unblock a waiting parent coordinator gain tie-break weight.
 *   5. Anti-Starvation Aging + Fair-Share Caps: +1 tier per 30m queued (capped at P1),
 *      with reserved interactive slots and per-pillar background caps.
 */

export const TIER_LABELS = Object.freeze(['urgent', 'interactive', 'batch', 'background']);
export const DEFAULT_PRIORITY_LIMITS = Object.freeze({
  maxSlots: 16,
  reservedInteractiveSlots: 4,
  maxBackgroundSlots: 6,
  maxPillarBackgroundSlots: 4,
  agingStepMs: 30 * 60 * 1000,
});

const P0_CHANNELS = new Set(['voice', 'call', 'phone', 'telegram', 'hub', 'discord', 'approval']);
const P1_CHANNELS = new Set(['cli', 'web', 'app', 'email', 'chat', 'desktop']);
const P2_ORIGINS = new Set(['batch', 'fanout', 'rehome']);
const P3_CHANNELS = new Set(['background', 'cron', 'timer', 'scheduled']);
const P3_ORIGINS = new Set(['cron', 'timer', 'background', 'auto-retry', 'scheduled']);

const URGENCY_RX = /\b(?:urgent|asap|right now|today|due today|deadline|otp|captcha|live call)\b/i;
const DEFER_RX = /\b(?:whenever|low priority|overnight|no rush|background)\b/i;

function normStr(val) {
  return String(val == null ? '' : val).trim().toLowerCase();
}

function parseExplicitPriority(raw) {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 3) return raw;
  const p = normStr(raw);
  if (!p) return null;
  if (['0', 'p0', 'urgent', 'high', 'critical'].includes(p)) return 0;
  if (['1', 'p1', 'interactive', 'normal', 'default'].includes(p)) return 1;
  if (['2', 'p2', 'batch', 'medium'].includes(p)) return 2;
  if (['3', 'p3', 'background', 'low', 'idle'].includes(p)) return 3;
  return null;
}

function parseTimestampMs(val) {
  if (val == null || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val < 1e12 ? val * 1000 : val;
  }
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function enqueueTimestampMs(job) {
  for (const key of ['enqueuedAt', 'enqueued_at', 'createdAt', 'created_at', 'queuedAt']) {
    const ms = parseTimestampMs(job?.[key]);
    if (ms !== null) return ms;
  }
  return null;
}

function isExpressJob(job, reasons) {
  if (!job || typeof job !== 'object') return false;
  if (job.express === false) return false;
  if (job.express === true) {
    reasons.push('express:explicit');
    return true;
  }
  const tierRaw = normStr(job.tier);
  if (job.tier0 === true || tierRaw === 'tier0' || tierRaw === 'tier-0' || job.tier === 0) {
    reasons.push('express:tier0');
    return true;
  }
  if (job.localModel === true || job.simpleText === true || job.simple_llm_only === true) {
    reasons.push('express:local_or_simple');
    return true;
  }
  const est = Number(job.estimatedSec ?? job.estimated_sec);
  const notThink = tierRaw !== 'think' && normStr(job.modelClass) !== 'strong';
  if (job.readOnly === true && notThink && (!Number.isFinite(est) || est <= 30)) {
    reasons.push('express:fast_read_only');
    return true;
  }
  if (Number.isFinite(est) && est > 0 && est <= 30 && notThink) {
    reasons.push('express:fast_est');
    return true;
  }
  return false;
}

export function scorePriority(job, nowMs = Date.now(), limits = DEFAULT_PRIORITY_LIMITS) {
  const item = job && typeof job === 'object' ? job : {};
  const reasons = [];
  const pillar = normStr(item.pillar || item.department || item.app || item.channel || 'general') || 'general';
  const express = isExpressJob(item, reasons);

  const ch = normStr(item.channel);
  const origin = normStr(item.origin);
  const explicit = parseExplicitPriority(item.priority);

  let baseTier = 1;
  if (explicit !== null) {
    baseTier = explicit;
    reasons.push(`base:explicit_p${explicit}`);
  } else if (item.approvalFollowup || item.liveCall || P0_CHANNELS.has(ch)) {
    baseTier = 0;
    reasons.push('base:interactive_p0');
  } else if (item.batchChild || item.depth >= 1 || P2_ORIGINS.has(origin)) {
    baseTier = 2;
    reasons.push('base:batch_p2');
  } else if (item.quiet === true || P3_CHANNELS.has(ch) || P3_ORIGINS.has(origin)) {
    baseTier = 3;
    reasons.push('base:background_p3');
  } else if (P1_CHANNELS.has(ch)) {
    baseTier = 1;
    reasons.push('base:interactive_p1');
  } else {
    reasons.push('base:default_p1');
  }

  let tier = baseTier;
  const text = [item.title, item.brief, item.prompt, item.text].filter(Boolean).join(' ').slice(0, 1500);
  if (explicit === null) {
    if (URGENCY_RX.test(text)) {
      tier = 0;
      reasons.push('cue:urgent');
    } else if (DEFER_RX.test(text) && baseTier >= 1) {
      tier = 3;
      reasons.push('cue:defer');
    }
  }

  const agingStep = limits.agingStepMs ?? DEFAULT_PRIORITY_LIMITS.agingStepMs;
  const enqueuedMs = enqueueTimestampMs(item);
  let agingBoost = 0;
  if (enqueuedMs !== null && nowMs > enqueuedMs && tier > 1 && agingStep > 0) {
    agingBoost = Math.floor((nowMs - enqueuedMs) / agingStep);
    if (agingBoost > 0) {
      tier = Math.max(1, tier - agingBoost);
      reasons.push(`aging:+${agingBoost}`);
    }
  }

  let tieBreak = 0;
  if (item.unblocksParent || item.unblocks_parent) {
    tieBreak += 20;
    reasons.push('tie:unblocks_parent');
  }
  if (typeof item.goalWeight === 'number' && Number.isFinite(item.goalWeight)) {
    tieBreak += item.goalWeight;
    reasons.push(`tie:goal_${item.goalWeight}`);
  }

  return {
    tier,
    label: TIER_LABELS[tier] || 'interactive',
    express,
    pillar,
    tieBreak,
    enqueuedMs: enqueuedMs ?? nowMs,
    reasons,
  };
}

export function sortQueueByPriority(jobs, nowMs = Date.now(), limits = DEFAULT_PRIORITY_LIMITS) {
  return [...(jobs || [])]
    .map((job) => ({ job, score: scorePriority(job, nowMs, limits) }))
    .sort((a, b) => {
      if (a.score.express !== b.score.express) return a.score.express ? -1 : 1;
      if (a.score.tier !== b.score.tier) return a.score.tier - b.score.tier;
      if (a.score.tieBreak !== b.score.tieBreak) return b.score.tieBreak - a.score.tieBreak;
      return a.score.enqueuedMs - b.score.enqueuedMs;
    })
    .map((entry) => ({ ...entry.job, _priority: entry.score }));
}

export function canAdmitPriorityJob(candidate, activeJobs = [], customLimits = {}, nowMs = Date.now()) {
  const limits = { ...DEFAULT_PRIORITY_LIMITS, ...customLimits };
  const score = scorePriority(candidate, nowMs, limits);
  if (score.express) {
    return { allowed: true, score, reason: 'express lane bypasses heavy queue caps' };
  }

  const active = activeJobs || [];
  if (active.length >= limits.maxSlots) {
    return { allowed: false, score, reason: `at max slot cap (${limits.maxSlots})` };
  }

  const maxP23 = Math.max(0, limits.maxSlots - limits.reservedInteractiveSlots);
  const activeScores = active.map((job) => scorePriority(job, nowMs, limits));
  const activeP23 = activeScores.filter((s) => s.tier >= 2).length;
  const activeP3 = activeScores.filter((s) => s.tier === 3).length;
  const activePillarBg = activeScores.filter((s) => s.tier === 3 && s.pillar === score.pillar).length;

  if (score.tier >= 2 && activeP23 >= maxP23) {
    return { allowed: false, score, reason: `reserved ${limits.reservedInteractiveSlots} interactive slots` };
  }
  if (score.tier === 3 && activeP3 >= limits.maxBackgroundSlots) {
    return { allowed: false, score, reason: `background cap reached (${limits.maxBackgroundSlots})` };
  }
  if (score.tier === 3 && activePillarBg >= limits.maxPillarBackgroundSlots) {
    return { allowed: false, score, reason: `pillar "${score.pillar}" background cap reached (${limits.maxPillarBackgroundSlots})` };
  }

  return { allowed: true, score, reason: 'admitted' };
}
