import { isTextOnlyProvider, normalizeExecutionTier, pulseQuota, selectForTier } from './execution-tier.js';

/**
 * Front door. A request with several independent parts is split into subtasks, each
 * tagged with a lane (code, write, browse or text). Independent subtasks are spawned in
 * parallel across nodes after one live quota pulse. Busy main accounts spill to reserve
 * accounts, and text-only services never take code, write or browse work.
 */
export const LANES = Object.freeze(['code', 'write', 'browse', 'text']);
const LANE_CAPABILITY = Object.freeze({ code: 'code', write: 'write', browse: 'browser', text: undefined });
const LANE_RULES = [
  ['browse', /\b(?:browse|browser|scrape|click|log ?in to|sign ?in to|fill (?:in|out) (?:the )?form|web ?page|website)\b|\bopen\b.*\b(?:site|page|portal|dashboard)\b|https?:\/\//i],
  ['code', /\b(?:code|bug|fix|refactor|test|tests|function|endpoint|api|deploy|build|compile|repo|commit|script)\b/i],
  ['write', /\b(?:write|save|create|edit|update|rename|move|delete)\b.*\b(?:file|folder|doc|document|sheet|spreadsheet|page|readme|config)\b/i],
];
const DEPENDENT = /^(?:then|after that|afterwards|once (?:that|done)|next)\b[,:]?\s*/i;
const FILLER = /^(?:also|and|plus)\b[,:]?\s*/i;

/** The lane a piece of work needs. Anything that changes nothing is `text`. */
export function laneFor(text = '') {
  for (const [lane, pattern] of LANE_RULES) if (pattern.test(text)) return lane;
  return 'text';
}

function parts(request) {
  const lines = request.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const listed = lines.filter(line => /^(?:\d+[.)]|[-*])\s+/.test(line));
  if (listed.length >= 2) return listed.map(line => line.replace(/^(?:\d+[.)]|[-*])\s+/, ''));
  return request.split(/;\s*|\.\s+(?=(?:also|then|and then|after that|next)\b)|,?\s+and then\s+|,\s*then\s+/i)
    .map(part => part.trim().replace(/[.;]+$/, '')).filter(Boolean);
}

/**
 * Split a request into subtasks. Parts that start with "then" or "after that" wait for
 * the part before them; the rest can run at the same time.
 */
export function decompose(request, { maxSubtasks = 6, tier } = {}) {
  if (typeof request !== 'string' || !request.trim()) throw new Error('Expected request text');
  const raw = request.trim();
  let pieces = parts(raw);
  if (pieces.length < 2 || pieces.some(piece => piece.split(/\s+/).length < 2)) pieces = [raw];
  if (pieces.length > maxSubtasks) pieces = [...pieces.slice(0, maxSubtasks - 1), pieces.slice(maxSubtasks - 1).join('; ')];
  const subtasks = [];
  for (const [index, piece] of pieces.entries()) {
    const dependent = index > 0 && (DEPENDENT.test(piece) || /\bthen\b/i.test(raw.split(piece)[0].slice(-12)));
    const text = piece.replace(DEPENDENT, '').replace(FILLER, '');
    subtasks.push({
      id: `s${index + 1}`,
      text,
      lane: laneFor(text),
      execution_tier: normalizeExecutionTier(tier, 't1_fast'),
      dependsOn: dependent ? [`s${index}`] : [],
    });
  }
  return subtasks;
}

/** Group subtasks into waves; each wave can run in parallel. */
export function waves(subtasks) {
  const done = new Set();
  const left = [...subtasks];
  const result = [];
  while (left.length) {
    const ready = left.filter(task => task.dependsOn.every(id => done.has(id)));
    if (!ready.length) throw new Error('Subtasks have a dependency loop or an unknown dependency');
    result.push(ready.map(task => task.id));
    for (const task of ready) { done.add(task.id); left.splice(left.indexOf(task), 1); }
  }
  return result;
}

/**
 * Plan one parallel batch. Runs a single quota pulse, then picks an account and a node
 * for every subtask in the first wave. `perAccountLimit` stops one account taking the
 * whole batch, which is what pushes work onto reserve accounts when main ones are busy.
 */
export async function planParallelSpawn(subtasks, {
  accounts = [], nodes = [], probe, floorPct, perAccountLimit = 2, now = Date.now(), timeoutMs, wave = 0,
} = {}) {
  if (!Array.isArray(subtasks) || !subtasks.length) throw new Error('Expected subtasks');
  if (!nodes.length) throw new Error('At least one node is needed');
  const plan = waves(subtasks);
  const ids = new Set(plan[wave] ?? []);
  const batch = subtasks.filter(task => ids.has(task.id));
  const pulsed = await pulseQuota(accounts, probe, { timeoutMs });
  const byId = new Map(pulsed.map(account => [account.id, account]));
  const uses = new Map();
  const slots = nodes.map(node => ({ ...node, free: Math.max(0, Number(node.slots ?? 1)) }));
  const spawns = [];
  const blocked = [];
  for (const task of batch) {
    const node = slots.filter(n => n.free > 0).sort((a, b) => b.free - a.free)[0];
    if (!node) { blocked.push({ id: task.id, reason: 'no free node slot' }); continue; }
    const pool = pulsed.map(account => (uses.get(account.id) ?? 0) >= perAccountLimit ? { ...account, limited: true } : account);
    const job = { capability: LANE_CAPABILITY[task.lane], execution_tier: task.execution_tier };
    // Reuse the batch pulse instead of probing every account again for every subtask.
    const reuse = account => { const { limited, pulse, ...reading } = byId.get(account.id) ?? {}; return reading; };
    const pick = await selectForTier(pool, job, { probe: reuse, floorPct, now, timeoutMs });
    if (!pick.provider) { blocked.push({ id: task.id, reason: pick.reason ?? 'no eligible account', skipped: pick.skipped }); continue; }
    if (task.lane !== 'text' && isTextOnlyProvider(pick.provider)) throw new Error(`Text-only account ${pick.provider.id} cannot take ${task.lane} work`);
    uses.set(pick.provider.id, (uses.get(pick.provider.id) ?? 0) + 1);
    node.free--;
    spawns.push({ id: task.id, lane: task.lane, node: node.id, machine: node.kind ?? 'cloud', account: pick.provider.id, spilled: pick.spilled, tier: pick.tier });
  }
  return {
    waves: plan,
    wave,
    spawns,
    blocked,
    pulse: { fresh: pulsed.filter(a => a.pulse === 'fresh').length, stale: pulsed.filter(a => a.pulse === 'stale').length },
    spilled: spawns.filter(spawn => spawn.spilled).length,
  };
}
