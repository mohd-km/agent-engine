import { timingSafeEqual } from 'node:crypto';
import { sizeDiff } from './diff-review.js';

/**
 * Mid-flight job controls. An owner can steer a running job with a note, cancel it,
 * retry a failed one, move it between a cloud node and a PC, or read its diff. The store
 * is a plain Map so hosts can swap in their own persistence.
 */
export const JOB_STATES = Object.freeze(['queued', 'running', 'done', 'failed', 'cancelled']);
export const MACHINES = Object.freeze(['cloud', 'pc']);
const LIVE = new Set(['queued', 'running']);

export function createJobControls({ store = new Map(), maxRetries = 2, getDiff, now = () => Date.now() } = {}) {
  const need = id => {
    const job = store.get(id);
    if (!job) { const e = new Error(`Unknown job: ${id}`); e.status = 404; throw e; }
    return job;
  };
  const refuse = (message) => { const e = new Error(message); e.status = 409; throw e; };
  const log = (job, action, detail = {}) => { job.history.push({ action, at: now(), ...detail }); return structuredClone(job); };

  return {
    add({ id, prompt, machine = 'cloud', status = 'queued', ...rest } = {}) {
      if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) throw new Error('Jobs need a safe id');
      if (store.has(id)) throw new Error(`Job ${id} already exists`);
      if (!MACHINES.includes(machine)) throw new Error('machine must be cloud or pc');
      if (!JOB_STATES.includes(status)) throw new Error('Invalid job status');
      const job = { ...rest, id, prompt, machine, status, attempts: 0, notes: [], history: [] };
      store.set(id, job);
      return log(job, 'add');
    },
    get: id => structuredClone(need(id)),
    update(id, patch = {}) {
      const job = need(id);
      if (patch.status && !JOB_STATES.includes(patch.status)) throw new Error('Invalid job status');
      Object.assign(job, patch);
      return log(job, 'update', { status: job.status });
    },
    steer(id, note) {
      const job = need(id);
      if (typeof note !== 'string' || !note.trim()) throw new Error('A steering note is required');
      if (!LIVE.has(job.status)) refuse(`Cannot steer a ${job.status} job`);
      job.notes.push({ note: note.trim().slice(0, 2000), at: now() });
      return log(job, 'steer');
    },
    cancel(id) {
      const job = need(id);
      if (!LIVE.has(job.status)) refuse(`Cannot cancel a ${job.status} job`);
      job.status = 'cancelled';
      return log(job, 'cancel');
    },
    retry(id) {
      const job = need(id);
      if (!['failed', 'cancelled'].includes(job.status)) refuse(`Only failed or cancelled jobs can be retried, not ${job.status}`);
      if (job.attempts >= maxRetries) refuse(`Retry limit of ${maxRetries} reached`);
      job.attempts++;
      job.status = 'queued';
      return log(job, 'retry', { attempt: job.attempts });
    },
    switchMachine(id, machine) {
      const job = need(id);
      if (!MACHINES.includes(machine)) throw new Error('machine must be cloud or pc');
      if (job.machine === machine) refuse(`Job is already on ${machine}`);
      if (['done', 'cancelled'].includes(job.status)) refuse(`Cannot move a ${job.status} job`);
      const from = job.machine;
      job.machine = machine;
      // A running job restarts on the new machine from its last checkpoint.
      if (job.status !== 'queued') job.status = 'queued';
      return log(job, 'switch_machine', { from, to: machine });
    },
    async diff(id, options) {
      const job = need(id);
      const text = typeof getDiff === 'function' ? String(await getDiff(structuredClone(job)) ?? '') : '';
      const size = sizeDiff(text, options);
      return { id, ...size, diff: size.mode === 'inline' ? text : undefined };
    },
  };
}

/**
 * HTTP routes for the controls. Returns a request handler that answers
 * GET /jobs/:id, GET /jobs/:id/diff, POST /jobs/:id/steer|cancel|retry|switch.
 * It returns false for paths it does not own, so it can sit in front of other routes.
 */
export function createJobControlHandler(controls, { token } = {}) {
  if (!token) throw new Error('A bearer token is required for job controls');
  const expected = Buffer.from(`Bearer ${token}`);
  const authorized = value => { const given = Buffer.from(value || ''); return given.length === expected.length && timingSafeEqual(given, expected); };
  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); return true; };
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const match = /^\/jobs\/([\w-]{1,80})(?:\/(steer|cancel|retry|switch|diff))?$/.exec(url.pathname);
    if (!match) return false;
    if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'Unauthorized' });
    const [, id, action] = match;
    try {
      if (req.method === 'GET' && !action) return send(res, 200, controls.get(id));
      if (req.method === 'GET' && action === 'diff') return send(res, 200, await controls.diff(id));
      if (req.method !== 'POST' || !action || action === 'diff') return send(res, 405, { error: 'Method not allowed' });
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > 16_384) return send(res, 413, { error: 'Request too large' }); }
      let body = {};
      if (raw.trim()) { try { body = JSON.parse(raw); } catch { return send(res, 400, { error: 'Invalid JSON' }); } }
      const result = action === 'steer' ? controls.steer(id, body.note)
        : action === 'cancel' ? controls.cancel(id)
        : action === 'retry' ? controls.retry(id)
        : controls.switchMachine(id, body.machine);
      return send(res, 200, result);
    } catch (error) {
      return send(res, error.status ?? 400, { error: error.message });
    }
  };
}
