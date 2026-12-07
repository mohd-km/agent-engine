import fs from 'node:fs/promises';
import path from 'node:path';

const MUTATING_VERB = /\b(?:add|remove|delete|complete|done|buy|update|edit|fix|debug|why|create|write|deploy|send|cancel)\b/i;
const HIGH_STAKES = /\b(?:outreach|cover letter|resume|cv|essay|proposal|pitch|email to|message to|contract|legal|payment|invoice|refund|bank|tax)\b/i;
const OFFLOAD_ELIGIBLE = /\b(?:classify|categorize|categorise|summarize|summarise|extract|rewrite|reformat|clean up|convert|translate|tl;?dr|bullet points?)\b/i;
const COMPLEX_CODE = /\b(?:refactor|debug|architect|implement|migrate|unit test|end-to-end|multi-file|pipeline|deploy|audit)\b/i;

async function readJsonSafe(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function readJsonlTail(file, limit = 5) {
  try {
    const lines = (await fs.readFile(file, 'utf8')).split(/\r?\n/).filter(Boolean);
    return lines.slice(-limit).map((line) => {
      try { return JSON.parse(line); } catch { return { raw: line }; }
    });
  } catch {
    return null;
  }
}

/**
 * Tier-0 deterministic fast-answer router (0 tokens, <1 ms for local state).
 * Answers routine read-only operational lookups without invoking any model.
 */
export async function resolveTier0(query, { dataDir, sources = {}, handlers = [] } = {}) {
  const raw = String(query ?? '').trim();
  const q = raw.toLowerCase();
  if (!q) return null;

  for (const handler of handlers) {
    if (typeof handler?.match === 'function' && handler.match(q, raw)) {
      const answer = await handler.run(raw);
      if (answer != null && String(answer).trim()) {
        return { tier: 0, tokensUsed: 0, source: handler.name || 'custom', answer };
      }
    }
  }

  // 1. Sync / node health lookup
  if (/\b(?:sync|heartbeat|health)\b/.test(q) && !MUTATING_VERB.test(q)) {
    const data = typeof sources.health === 'function'
      ? await sources.health()
      : (sources.health ?? (dataDir ? await readJsonSafe(path.join(dataDir, 'health.json')) : null));
    if (data) {
      const summary = typeof data === 'string'
        ? data
        : `Status: ${data.status || (data.healthy ? 'ok' : 'unknown')} | updated: ${data.lastSync || data.updatedAt || 'unknown'}`;
      return { tier: 0, tokensUsed: 0, source: 'health', answer: summary };
    }
  }

  // 2. Active tasks / queue lookup
  if (/\b(?:tasks?|queue|running)\b/.test(q) && /\b(?:list|show|what|active|status|check)\b/.test(q) && !MUTATING_VERB.test(q)) {
    const data = typeof sources.tasks === 'function'
      ? await sources.tasks()
      : (sources.tasks ?? (dataDir ? await readJsonSafe(path.join(dataDir, 'queue', 'queue.json')) : null));
    if (data) {
      const answer = typeof data === 'string'
        ? data
        : Array.isArray(data)
          ? `${data.length} queued job(s): ${data.filter(j => j.status === 'running').length} running, ${data.filter(j => j.status === 'pending').length} pending`
          : JSON.stringify(data);
      return { tier: 0, tokensUsed: 0, source: 'tasks', answer };
    }
  }

  // 3. Recent execution trail events
  if (/\b(?:events?|trail|recent|log)\b/.test(q) && /\b(?:tail|last|recent|show|what|check)\b/.test(q) && !MUTATING_VERB.test(q)) {
    const data = typeof sources.events === 'function'
      ? await sources.events()
      : (sources.events ?? (dataDir ? await readJsonlTail(path.join(dataDir, 'trail.jsonl'), 5) : null));
    if (data) {
      const answer = typeof data === 'string'
        ? data
        : Array.isArray(data)
          ? data.map(row => row.outcome || row.raw || JSON.stringify(row)).join('\n')
          : JSON.stringify(data);
      return { tier: 0, tokensUsed: 0, source: 'trail', answer };
    }
  }

  // 4. Read-only todo / checklist lookup
  if (/\b(?:todo|to-do|checklist|shopping)\b/.test(q) && /\b(?:list|show|what|read|check)\b/.test(q) && !MUTATING_VERB.test(q)) {
    const listName = /\bshopping\b/.test(q) ? 'shopping' : 'todo';
    const data = typeof sources.todos === 'function'
      ? await sources.todos(listName)
      : (sources.todos ?? (dataDir ? await readJsonSafe(path.join(dataDir, 'todos.json')) : null));
    if (data) {
      const items = Array.isArray(data) ? data : data[listName];
      if (items) {
        const answer = typeof items === 'string' ? items : items.join('\n');
        return { tier: 0, tokensUsed: 0, source: `todos:${listName}`, answer };
      }
    }
  }

  // 5. Read-only calendar / schedule lookup
  if (/\b(?:calendar|schedule|meetings?|agenda)\b/.test(q) && /\b(?:today|list|show|what|check|upcoming)\b/.test(q) && !MUTATING_VERB.test(q)) {
    const data = typeof sources.calendar === 'function'
      ? await sources.calendar()
      : (sources.calendar ?? (dataDir ? await readJsonSafe(path.join(dataDir, 'calendar.json')) : null));
    if (data) {
      const answer = typeof data === 'string'
        ? data
        : Array.isArray(data)
          ? (data.length ? data.map(ev => `${ev.time || ev.start || ''} ${ev.title || ev.summary || JSON.stringify(ev)}`.trim()).join('\n') : 'No events scheduled.')
          : JSON.stringify(data);
      return { tier: 0, tokensUsed: 0, source: 'calendar', answer };
    }
  }

  // 6. Read-only package / delivery watch lookup
  if (/\b(?:deliveries|delivery|packages?|shipments?|orders?)\b/.test(q) && /\b(?:list|show|what|status|track|check|watch)\b/.test(q) && !MUTATING_VERB.test(q)) {
    const data = typeof sources.deliveries === 'function'
      ? await sources.deliveries()
      : (sources.deliveries ?? (dataDir ? await readJsonSafe(path.join(dataDir, 'deliveries.json')) : null));
    if (data) {
      const answer = typeof data === 'string'
        ? data
        : Array.isArray(data)
          ? (data.length ? data.map(item => `${item.item || item.id || 'Package'}: ${item.status || 'in transit'}`).join('\n') : 'No active deliveries.')
          : JSON.stringify(data);
      return { tier: 0, tokensUsed: 0, source: 'deliveries', answer };
    }
  }

  return null;
}

/**
 * Decide whether a self-contained text prompt can safely offload to a local open-weight model
 * (Tier-1) instead of consuming frontier coding CLI quota.
 */
export function shouldOffloadToLocal(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text) return { eligible: false, reason: 'empty prompt' };
  if (HIGH_STAKES.test(text)) return { eligible: false, reason: 'high-stakes writing stays on frontier model' };
  if (COMPLEX_CODE.test(text)) return { eligible: false, reason: 'code or multi-step work needs coding CLI' };
  if (OFFLOAD_ELIGIBLE.test(text)) return { eligible: true, reason: 'self-contained text transform eligible for local open-weight model' };
  return { eligible: false, reason: 'general request routed to standard engine chain' };
}

/**
 * Tier-1 local open-weight model offload via an OpenAI-compatible endpoint
 * (for example Ollama, llama.cpp server, or vLLM).
 */
export async function localModelOffload(prompt, {
  baseUrl = process.env.LOCAL_MODEL_URL || 'http://127.0.0.1:11434/v1/chat/completions',
  model = process.env.LOCAL_MODEL_FAST || 'qwen3:8b',
  thinkModel = process.env.LOCAL_MODEL_THINK || model,
  think = false,
  system,
  temperature = 0.2,
  timeoutMs = 45_000,
  fetchImpl = fetch,
} = {}) {
  const chosenModel = think ? thinkModel : model;
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: String(prompt ?? '') });

  const response = await fetchImpl(baseUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: chosenModel, messages, temperature }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const err = new Error(`Local model HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }
  const data = await response.json();
  const text = data?.choices?.[0]?.message?.content?.trim() ?? '';
  if (!text) throw new Error('Local model returned an empty reply');
  return { tier: 1, model: chosenModel, via: 'local-open-weight', answer: text };
}

/**
 * Try Tier-0 deterministic lookup first (0 tokens). If no deterministic rule matches
 * and local offload is enabled for an eligible self-contained text task, use Tier-1.
 */
export async function answerFast(query, {
  dataDir,
  sources,
  handlers,
  allowLocalModel = false,
  localModelOptions = {},
} = {}) {
  const tier0 = await resolveTier0(query, { dataDir, sources, handlers });
  if (tier0) return tier0;

  const check = shouldOffloadToLocal(query);
  if (allowLocalModel && check.eligible) {
    return localModelOffload(query, localModelOptions);
  }
  return { tier: 'escalate', handled: false, reason: check.reason };
}
