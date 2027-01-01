/**
 * Cross-harness adversarial review. A second harness (a different tool or vendor from the
 * author) reads a diff and looks for problems. The reviewer is read-only. Small diffs are
 * sent inline; large ones are collected by the reviewer with git, so the prompt stays small.
 * The same packet shape rescues a stuck agent: the reviewer sees the work so far and the
 * repeated error, and proposes the next step.
 */
export const INLINE_DIFF_MAX_CHARS = 12_000;
export const REVIEW_TOOLS = Object.freeze(['read_file', 'search', 'git diff', 'git show', 'git log']);
const VERDICTS = new Set(['approve', 'changes']);
const SAFE_REF = /^[\w./@^~-]{1,200}$/;

/** Measure a unified diff and decide whether to send it inline or let the reviewer collect it. */
export function sizeDiff(diff = '', { inlineMax = INLINE_DIFF_MAX_CHARS } = {}) {
  const text = String(diff);
  const files = new Set(Array.from(text.matchAll(/^\+\+\+ b\/(.+)$/gm), m => m[1]));
  let added = 0;
  let removed = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added++;
    else if (line.startsWith('-') && !line.startsWith('---')) removed++;
  }
  return { mode: text.length <= inlineMax ? 'inline' : 'self_collect', chars: text.length, files: [...files], added, removed };
}

/** Pick the first reviewer from a different harness than the author. */
export function pickReviewer(author, reviewers = []) {
  const authorHarness = typeof author === 'string' ? author : author?.harness;
  if (!authorHarness) throw new Error('The author harness is required');
  const reviewer = reviewers.find(r => r && r.harness && r.harness !== authorHarness && r.available !== false);
  if (!reviewer) throw new Error(`No reviewer from a harness other than ${authorHarness}`);
  return reviewer;
}

function collectCommand(repo, base, head) {
  for (const ref of [base, head]) if (!SAFE_REF.test(String(ref))) throw new Error(`Unsafe git ref: ${ref}`);
  return ['git', ...(repo ? ['-C', repo] : []), 'diff', '--end-of-options', `${base}..${head}`];
}

/**
 * Build a read-only review packet for a second harness.
 * `mode` is `review` for a finished diff and `rescue` for a stuck agent.
 */
export function buildReviewPacket({ diff = '', author, reviewers, repo, base = 'HEAD~1', head = 'HEAD', inlineMax, mode = 'review', goal = '', errors = [] } = {}) {
  if (!['review', 'rescue'].includes(mode)) throw new Error('mode must be review or rescue');
  const reviewer = pickReviewer(author, reviewers);
  const size = sizeDiff(diff, { inlineMax });
  const ask = mode === 'review'
    ? 'Act as a sceptical reviewer. Find bugs, security holes, missing tests and behaviour changes the goal did not ask for. Do not praise.'
    : 'The author agent is stuck. Read the work so far and the repeated errors, name the root cause and give the smallest next step.';
  const lines = [
    `[${mode.toUpperCase()}] author=${typeof author === 'string' ? author : author.harness} reviewer=${reviewer.harness}`,
    goal ? `Goal: ${String(goal).slice(0, 500)}` : null,
    ask,
    'You are read-only. Do not edit files, run builds that write, push or deploy.',
    size.mode === 'inline'
      ? `Diff (${size.files.length} files, +${size.added} -${size.removed}):\n${diff}`
      : `The diff is large (${size.chars} characters, ${size.files.length} files). Collect it yourself with: ${collectCommand(repo, base, head).join(' ')}`,
    errors.length ? `Repeated errors:\n${errors.slice(-3).map(e => `- ${String(e).slice(0, 300)}`).join('\n')}` : null,
    'Reply with JSON only: {"verdict":"approve"|"changes","findings":[{"file":"","line":0,"severity":"high|medium|low","issue":"","fix":""}]}',
  ].filter(Boolean);
  return {
    mode,
    reviewer: reviewer.id ?? reviewer.harness,
    harness: reviewer.harness,
    readOnly: true,
    allowedTools: [...REVIEW_TOOLS],
    diffMode: size.mode,
    size,
    ...(size.mode === 'self_collect' ? { collect: collectCommand(repo, base, head) } : {}),
    prompt: lines.join('\n\n'),
  };
}

/** Parse a reviewer reply. Anything unreadable counts as `changes`, so review fails closed. */
export function parseReview(text = '') {
  const match = /\{[\s\S]*\}/.exec(String(text));
  try {
    const data = JSON.parse(match?.[0] ?? '');
    if (!VERDICTS.has(data.verdict)) throw new Error('bad verdict');
    const findings = Array.isArray(data.findings) ? data.findings.filter(f => f && typeof f.issue === 'string') : [];
    const verdict = findings.some(f => f.severity === 'high') ? 'changes' : data.verdict;
    return { verdict, findings, parsed: true };
  } catch {
    return { verdict: 'changes', findings: [{ severity: 'high', issue: 'The review reply could not be read' }], parsed: false };
  }
}

/**
 * Decide whether a running job is stuck: no progress for `stallMs`, or the same error
 * `maxRepeats` times in a row.
 */
export function detectStuck(job = {}, { now = Date.now(), stallMs = 10 * 60_000, maxRepeats = 3 } = {}) {
  if (job.status && job.status !== 'running') return { stuck: false, reason: `job is ${job.status}` };
  const last = Number(job.lastProgressAt ?? job.startedAt);
  if (Number.isFinite(last) && now - last >= stallMs) return { stuck: true, reason: `no progress for ${Math.round((now - last) / 60_000)} minutes` };
  const errors = (job.errors ?? []).map(e => String(e).replace(/\d+/g, '#').trim());
  const tail = errors.slice(-maxRepeats);
  if (tail.length === maxRepeats && tail.every(e => e === tail[0])) return { stuck: true, reason: `same error ${maxRepeats} times` };
  return { stuck: false, reason: 'making progress' };
}
