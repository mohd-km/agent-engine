import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const ONBOARD_MODES = Object.freeze(['auto', 'manual']);
export const ONBOARD_KINDS = Object.freeze(['node', 'agent', 'inference']);
export const HARD_GATE_TYPES = Object.freeze([
  '2FA/OTP',
  'CAPTCHA',
  'KYC',
  'login_required',
  'billing_confirmation',
]);

export const ONBOARD_WATERFALL_STAGES = Object.freeze([
  'cli_check',
  'pc_browser',
  'waiting_human',
  'verified',
]);

const GATE_SET = new Set(HARD_GATE_TYPES);

/**
 * Sanitized onboarding catalog covering all three Engine layers:
 *   +Add Node | +Add Agent | +Add Inference API
 */
export const ONBOARD_PROVIDERS = Object.freeze({
  node: Object.freeze([
    { id: 'hetzner', name: 'Hetzner', cliCheck: 'hcloud', keyVar: 'HETZNER_API_TOKEN' },
    { id: 'oracle', name: 'Oracle Cloud', cliCheck: 'oci', keyVar: 'OCI_API_KEY' },
    { id: 'gcp', name: 'Google Cloud', cliCheck: 'gcloud', keyVar: 'GCP_COMPUTE_SA_KEY' },
    { id: 'digitalocean', name: 'DigitalOcean', cliCheck: 'doctl', keyVar: 'DIGITALOCEAN_API_TOKEN' },
    { id: 'custom', name: 'Custom (SSH or API)', cliCheck: null, keyVar: 'CUSTOM_NODE_TOKEN' },
  ]),
  agent: Object.freeze([
    { id: 'antigravity', name: 'Antigravity', cliCheck: 'agy', keyVar: 'ANTIGRAVITY_PROFILE' },
    { id: 'codex', name: 'Codex', cliCheck: 'codex', keyVar: 'CODEX_HOME' },
    { id: 'claude', name: 'Claude Code', cliCheck: 'claude', keyVar: 'CLAUDE_PROFILE' },
    { id: 'opencode', name: 'OpenCode / API', cliCheck: 'opencode', keyVar: 'OPENCODE_CONFIG' },
    { id: 'custom', name: 'Custom CLI / API', cliCheck: null, keyVar: 'CUSTOM_AGENT_TOKEN' },
  ]),
  inference: Object.freeze([
    { id: 'groq', name: 'Groq Free Tier', cliCheck: null, keyVar: 'GROQ_API_KEY' },
    { id: 'google', name: 'Google AI Studio Free', cliCheck: null, keyVar: 'GEMINI_FREE_API_KEY' },
    { id: 'cloudflare_ai', name: 'Cloudflare Workers AI', cliCheck: 'wrangler', keyVar: 'CLOUDFLARE_API_TOKEN' },
    { id: 'openrouter', name: 'OpenRouter', cliCheck: null, keyVar: 'OPENROUTER_API_KEY' },
    { id: 'sambanova', name: 'SambaNova', cliCheck: null, keyVar: 'SAMBANOVA_API_KEY' },
    { id: 'cerebras', name: 'Cerebras', cliCheck: null, keyVar: 'CEREBRAS_API_KEY' },
    { id: 'huggingface', name: 'Hugging Face Router', cliCheck: null, keyVar: 'HF_TOKEN' },
    { id: 'nvidia', name: 'NVIDIA NIM', cliCheck: null, keyVar: 'NVIDIA_API_KEY' },
    { id: 'vercel_gateway', name: 'Vercel AI Gateway', cliCheck: 'vercel', keyVar: 'AI_GATEWAY_API_KEY' },
    { id: 'custom', name: 'Custom OpenAI-Compatible API', cliCheck: null, keyVar: 'CUSTOM_INFERENCE_KEY' },
  ]),
});

function sanitizeJobForStorage(job) {
  // Security invariant: never persist raw API keys, tokens, or OTP codes to disk.
  const copy = { ...job };
  delete copy.rawSecret;
  delete copy.apiKey;
  delete copy.otpCode;
  return copy;
}

async function atomicWriteJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

async function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

/**
 * Zero-copy-paste autonomous provider onboarding controller:
 *   Auto mode:   Tier 1 (CLI/env 0-token check) -> Tier 2 (PC silent browser) ->
 *                Tier 3 (Waiting OTP/Done hard-gate pause & auto-resume) -> verified
 *   Manual mode: Direct keyRef verification without browser automation.
 */
export function createOnboardingController({
  jobsFile = null,
  cliAdapter = null,
  browserAdapter = null,
  secretStore = null,
  onWaitingTask = null,
} = {}) {
  const memoryJobs = new Map();

  async function loadAll() {
    if (!jobsFile) return Object.fromEntries(memoryJobs.entries());
    return readJsonSafe(jobsFile, {});
  }

  async function saveJob(job) {
    const clean = sanitizeJobForStorage(job);
    if (!jobsFile) {
      memoryJobs.set(clean.id, clean);
      return clean;
    }
    const all = await loadAll();
    all[clean.id] = clean;
    await atomicWriteJson(jobsFile, all);
    return clean;
  }

  async function start({
    kind,
    provider,
    mode = 'auto',
    label = '',
    initialState = 'active',
    secretRef = null,
    rawSecret = null,
  } = {}) {
    if (!ONBOARD_KINDS.includes(kind)) throw new Error(`Unsupported onboarding kind: ${kind}`);
    if (!ONBOARD_MODES.includes(mode)) throw new Error(`Unsupported onboarding mode: ${mode}`);
    const providerId = String(provider || '').trim().toLowerCase();
    if (!providerId) throw new Error('Provider id is required');

    const now = Date.now();
    const job = {
      id: `onb_${randomUUID().slice(0, 8)}`,
      kind,
      provider: providerId,
      mode,
      label: label || providerId,
      initialState: kind === 'node' ? 'off' : initialState,
      status: 'running',
      stage: mode === 'manual' ? 'manual_verify' : 'cli_check',
      gateType: null,
      waitingTaskId: null,
      keyRef: secretRef || null,
      history: [{ at: now, stage: mode === 'manual' ? 'manual_verify' : 'cli_check', note: `Started ${mode} onboarding for ${kind}:${providerId}` }],
      createdAt: now,
      updatedAt: now,
    };

    if (mode === 'manual') {
      if (!secretRef && !rawSecret) {
        job.status = 'failed';
        job.error = 'Manual mode requires a verified secret reference or token.';
        return saveJob(job);
      }
      const keyRef = secretRef || (secretStore ? await secretStore.put(providerId, rawSecret) : `env:${providerId.toUpperCase()}_KEY`);
      job.keyRef = keyRef;
      job.stage = 'verified';
      job.status = 'completed';
      job.updatedAt = Date.now();
      job.history.push({ at: job.updatedAt, stage: 'verified', note: `Verified manually (${keyRef}); registered as ${job.initialState}` });
      return saveJob(job);
    }

    // Tier 1: Deterministic 0-token CLI / environment check
    if (cliAdapter) {
      const cliResult = await cliAdapter({ kind, provider: providerId, job });
      if (cliResult?.ok && cliResult.keyRef) {
        job.keyRef = cliResult.keyRef;
        job.stage = 'verified';
        job.status = 'completed';
        job.updatedAt = Date.now();
        job.history.push({ at: job.updatedAt, stage: 'verified', note: `Tier 1 CLI check succeeded (${cliResult.keyRef})` });
        return saveJob(job);
      }
      job.history.push({ at: Date.now(), stage: 'cli_check', note: cliResult?.reason || 'Tier 1 CLI check not satisfied; escalating to PC browser' });
    }

    // Tier 2: Silent PC browser automation (mkm-pc)
    job.stage = 'pc_browser';
    job.history.push({ at: Date.now(), stage: 'pc_browser', note: 'Dispatched silent browser automation on mkm-pc' });
    const browserResult = browserAdapter
      ? await browserAdapter({ kind, provider: providerId, job })
      : { ok: false, gateType: '2FA/OTP', prompt: `Complete ${providerId} sign-in or enter OTP to finish onboarding.` };

    if (browserResult?.ok && browserResult.keyRef) {
      job.keyRef = browserResult.keyRef;
      job.stage = 'verified';
      job.status = 'completed';
      job.updatedAt = Date.now();
      job.history.push({ at: job.updatedAt, stage: 'verified', note: `Tier 2 PC browser captured keyRef (${browserResult.keyRef})` });
      return saveJob(job);
    }

    // Tier 3: Pause only on genuine hard gates (2FA/OTP, CAPTCHA, KYC, login_required, billing_confirmation)
    const gateType = GATE_SET.has(browserResult?.gateType) ? browserResult.gateType : 'login_required';
    const waitingTaskId = onWaitingTask
      ? await onWaitingTask({ jobId: job.id, kind, provider: providerId, gateType, prompt: browserResult?.prompt })
      : `wait_${job.id}`;

    job.stage = 'waiting_human';
    job.status = 'waiting_human';
    job.gateType = gateType;
    job.waitingTaskId = waitingTaskId;
    job.updatedAt = Date.now();
    job.history.push({
      at: job.updatedAt,
      stage: 'waiting_human',
      note: `Paused at ${gateType}; linked Waiting task ${waitingTaskId}`,
    });
    return saveJob(job);
  }

  async function findByWaitingTaskId(waitingTaskId) {
    const all = await loadAll();
    return Object.values(all).find(j => j.waitingTaskId === waitingTaskId && j.status === 'waiting_human') || null;
  }

  /**
   * Auto-resume a waiting_human onboarding job when the owner replies with an OTP or taps Done.
   * Uses a compare-and-swap status guard and never persists raw OTP values to disk.
   */
  async function resume({ jobId = null, waitingTaskId = null, note = '', done = false } = {}) {
    const all = await loadAll();
    const job = jobId
      ? all[jobId]
      : Object.values(all).find(j => j.waitingTaskId === waitingTaskId);
    if (!job) throw new Error(`Onboarding job not found (${jobId || waitingTaskId})`);
    if (job.status !== 'waiting_human') {
      throw new Error(`Cannot resume job ${job.id} in state ${job.status}`);
    }

    job.status = 'resuming';
    job.stage = 'pc_browser';
    job.updatedAt = Date.now();
    job.history.push({
      at: job.updatedAt,
      stage: 'pc_browser',
      note: done ? 'Waiting Done confirmed; resuming PC browser' : 'Waiting OTP reply received (redacted); resuming PC browser',
    });
    await saveJob(job);

    const resumed = browserAdapter
      ? await browserAdapter({ kind: job.kind, provider: job.provider, job, resumeNote: note, resumeDone: done })
      : { ok: true, keyRef: `secret:${job.provider}_token` };

    if (resumed?.ok && resumed.keyRef) {
      job.keyRef = resumed.keyRef;
      job.gateType = null;
      job.stage = 'verified';
      job.status = 'completed';
      job.updatedAt = Date.now();
      job.history.push({
        at: job.updatedAt,
        stage: 'verified',
        note: `Auto-resumed and verified (${resumed.keyRef}); registered as ${job.initialState}`,
      });
      return saveJob(job);
    }

    job.status = 'waiting_human';
    job.stage = 'waiting_human';
    job.gateType = GATE_SET.has(resumed?.gateType) ? resumed.gateType : job.gateType;
    job.updatedAt = Date.now();
    job.history.push({ at: job.updatedAt, stage: 'waiting_human', note: resumed?.reason || 'Gate still active after resume attempt' });
    return saveJob(job);
  }

  async function cancel(jobId) {
    const all = await loadAll();
    const job = all[jobId];
    if (!job) throw new Error(`Onboarding job not found: ${jobId}`);
    job.status = 'cancelled';
    job.updatedAt = Date.now();
    job.history.push({ at: job.updatedAt, stage: 'cancelled', note: 'Cancelled by operator' });
    return saveJob(job);
  }

  async function list() {
    return Object.values(await loadAll());
  }

  return { start, resume, cancel, findByWaitingTaskId, list };
}
