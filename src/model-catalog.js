const FAST = /(?:^|[-_/:])(?:fast|flash|lite|mini|nano|small|instant|haiku|turbo|low)(?:$|[-_/:])/i;
const THINK = /(?:^|[-_/:])(?:think(?:ing)?|reason(?:ing)?|reasoner|deepseek-r1|qwq|o[134]|pro|opus)(?:$|[-_/:])/i;
const NON_CHAT = /(?:embed|rerank|whisper|moderation|tts|transcrib|image-gen|guard)/i;

function modelRole(row, ollama) {
  if (row.role === 'fast' || row.role === 'think') return row.role;
  if (THINK.test(row.id)) return 'think';
  if (FAST.test(row.id)) return 'fast';
  if (row.reasoning_options || row.supported_parameters?.includes('reasoning') ||
      row.supported_parameters?.includes('reasoning_effort')) return 'think';
  if (ollama && /^qwen/i.test(row.id)) return /coder/i.test(row.id) ? 'think' : 'fast';
  return 'fast';
}

export function selectCatalogModels(payload, { ollama = false } = {}) {
  const rows = ollama ? payload?.models : payload?.data;
  if (!Array.isArray(rows)) throw new Error('Invalid inference catalog');
  const models = rows.flatMap(row => {
    const id = ollama ? row?.name ?? row?.model : row?.id;
    const outputs = row?.architecture?.output_modalities ?? row?.output_modalities;
    if (typeof id !== 'string' || !id.trim() || NON_CHAT.test(id) ||
        (Array.isArray(outputs) && !outputs.includes('text')) ||
        (row.type && row.type !== 'language' && row.type !== 'chat')) return [];
    const cost = Number(row.pricing?.prompt ?? row.pricing?.input) +
      Number(row.pricing?.completion ?? row.pricing?.output);
    return [{ id, role: modelRole({ ...row, id }, ollama), cost: Number.isFinite(cost) && cost >= 0 ? cost : Infinity }];
  });
  // Prefer known low-cost models inside each role. Without prices, keep the provider's catalog order.
  models.sort((a, b) => a.cost - b.cost);
  return Object.fromEntries(['fast', 'think'].map(role => [role, models.find(model => model.role === role)?.id]));
}

export function gatewayCatalog({ url, key, ollama = false, fetcher = globalThis.fetch, now = Date.now }) {
  const endpoint = new URL(url);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash) throw new Error('Invalid inference catalog endpoint');
  let pending;
  let cached;
  let expires = 0;
  return async () => {
    if (now() < expires) return cached;
    if (!pending) {
      pending = Promise.resolve().then(async () => {
        try {
          const response = await fetcher(endpoint.href, { redirect: 'error',
            headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(5_000) });
          if (!response.ok) throw new Error(`Inference catalog HTTP ${response.status}`);
          cached = selectCatalogModels(await response.json(), { ollama });
          expires = now() + 15 * 60_000;
          return cached;
        } catch (error) {
          if (!cached) throw error;
          expires = now() + 30_000;
          return cached;
        } finally {
          pending = undefined;
        }
      });
    }
    return pending;
  };
}

export function quotaFamily(provider, role) {
  if (role !== 'fast' && role !== 'think') throw new Error('Unknown inference role');
  return `${provider.id}|${provider.quotaFamilies?.[role] ?? role}`;
}
