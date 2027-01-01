/**
 * Friction-to-repair scanner. Reads an event log with plain code (no model, no tokens),
 * groups repeated failures by a normalised signature and turns each cluster into a
 * concrete repair proposal. Like a body that grows a callus where it keeps rubbing,
 * the system fixes the spots that keep hurting.
 */
const REPAIRS = [
  [/timeout|timed out|etimedout/i, 'Raise the timeout for this step or move it to a faster tier.'],
  [/\b(?:401|403)\b|unauthori[sz]ed|forbidden|expired token|auth/i, 'Refresh the credential and add a health check that catches expiry early.'],
  [/\b429\b|rate limit|quota|too many requests/i, 'Back off and spill to a reserve account before the limit is hit.'],
  [/enoent|no such file|not found|404/i, 'Fix the path or register the missing file, then add a check for it.'],
  [/econnrefused|econnreset|network|dns|socket hang up/i, 'Add a retry with backoff and check the service is up before calling it.'],
  [/parse|json|syntax|unexpected token/i, 'Validate the output shape and fail with a clear message instead of guessing.'],
  [/permission|eacces|eperm/i, 'Run the step with the right owner instead of widening permissions.'],
];
const FALLBACK_REPAIR = 'Add a regression test for this failure and a guard that stops it early.';

/** Reduce an error to a stable shape: no numbers, IDs, paths or quoted values. */
export function signatureOf(error = '') {
  return String(error).toLowerCase()
    .replace(/(?:[a-z]:)?[\\/][\w.\\/-]+/g, '<path>')
    .replace(/\b[0-9a-f]{8,}\b/g, '<id>')
    .replace(/(["'`]).*?\1/g, '<value>')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export function repairFor(text = '') {
  for (const [pattern, repair] of REPAIRS) if (pattern.test(text)) return repair;
  return FALLBACK_REPAIR;
}

/**
 * Scan events shaped `{ at, action, ok, error | code }`.
 * Returns friction clusters with a count, a severity and a repair proposal.
 */
export function scanFriction(events = [], { now = Date.now(), windowMs = 7 * 24 * 60 * 60_000, minRepeats = 3 } = {}) {
  const since = now - windowMs;
  const clusters = new Map();
  let scanned = 0;
  for (const event of events) {
    if (!event || event.ok !== false) continue;
    const at = typeof event.at === 'number' ? event.at : Date.parse(event.at);
    if (!Number.isFinite(at) || at < since || at > now) continue;
    scanned++;
    const action = String(event.action ?? event.tool ?? 'unknown').slice(0, 80);
    const raw = String(event.error ?? event.code ?? 'failed');
    const key = `${action}|${signatureOf(raw)}`;
    const row = clusters.get(key) ?? { action, signature: signatureOf(raw), sample: raw.slice(0, 200), count: 0, firstAt: at, lastAt: at };
    row.count++;
    row.firstAt = Math.min(row.firstAt, at);
    row.lastAt = Math.max(row.lastAt, at);
    clusters.set(key, row);
  }
  const friction = [...clusters.values()]
    .filter(row => row.count >= minRepeats)
    .map(row => ({ ...row, severity: row.count >= minRepeats * 2 ? 'high' : 'medium', repair: repairFor(`${row.sample} ${row.signature}`) }))
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
  return { scanned, clusters: clusters.size, friction, tokens: 0 };
}

export function formatFrictionReport(report) {
  if (!report.friction.length) return `No repeated friction in ${report.scanned} failures.`;
  return [
    `${report.friction.length} friction point${report.friction.length === 1 ? '' : 's'} in ${report.scanned} failures:`,
    ...report.friction.map(row => `- [${row.severity}] ${row.action} x${row.count}: ${row.signature}\n  Repair: ${row.repair}`),
  ].join('\n');
}
