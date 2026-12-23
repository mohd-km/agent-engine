const NON_CHAT = /(?:embed|rerank|whisper|moderation|tts|transcrib|image-gen|guard)/i;
const version = row => String(row.generation ?? row.id.match(/\d+(?:\.\d+)*/)?.[0] ?? '0');
const compare = (a, b) => version(a).localeCompare(version(b), 'en', { numeric: true });

function modelRole(row) {
  if (['fast', 'think'].includes(row.role)) return row.role;
  if (row.reasoning_options || row.supported_parameters?.some(p => ['reasoning', 'reasoning_effort'].includes(p)) ||
      /(?:^|[-_/:])(?:think(?:ing)?|reason(?:ing)?|reasoner|coder|pro)(?:$|[-_/:])/i.test(row.id)) return 'think';
  return 'fast';
}

// Discard dominated choices before using provider priority to break trade-offs.
function best(rows) {
  const frontier = rows.filter(a => !rows.some(b => b.quality >= a.quality && b.ms <= a.ms &&
    b.cost <= a.cost && (b.quality > a.quality || b.ms < a.ms || b.cost < a.cost)));
  return frontier.sort((a, b) => b.quality - a.quality || a.ms - b.ms ||
    a.priority - b.priority || a.cost - b.cost)[0];
}

export function selectCatalogModels(payload, { ollama = false, telemetry = {} } = {}) {
  const rows = Array.isArray(payload?.data) ? payload.data : payload?.models;
  if (!Array.isArray(rows)) throw new Error('Invalid inference catalog');
  const models = rows.flatMap(row => {
    const id = ollama ? row?.name ?? row?.model : row?.id ?? row?.slug;
    const outputs = row?.architecture?.output_modalities ?? row?.output_modalities;
    if (typeof id !== 'string' || !id.trim() || row.visibility === 'hide' || NON_CHAT.test(id) ||
        (Array.isArray(outputs) && !outputs.includes('text')) ||
        (row.type && !['language', 'chat'].includes(row.type))) return [];
    const cost = Number(row.pricing?.prompt ?? row.pricing?.input) +
      Number(row.pricing?.completion ?? row.pricing?.output);
    return [{ id, generation: row.generation, role: modelRole({ ...row, id }),
      premium: row.premium || row.flagship || /premium|flagship|most capable/i.test(row.description ?? ''),
      quality: Number.isFinite(row.quality) ? row.quality : 0,
      priority: row.priority ?? 99, ms: telemetry[id]?.latencyMs ?? row.latencyMs ?? Infinity,
      burn: telemetry[id]?.medianBurnTokens, cost: Number.isFinite(cost) && cost >= 0 ? cost : Infinity }];
  });
  const standard = models.filter(m => !m.premium);
  const baseline = best(standard.filter(m => m.role === 'think')) ?? best(standard);
  const newer = baseline && best(models.filter(m => m.premium && compare(m, baseline) > 0 &&
    !(baseline.burn > 0 && m.burn > baseline.burn * 1.5)));
  const ranked = models.some(m => m.premium);
  const think = newer ?? best(standard.filter(m => m.role === 'think')) ?? (ranked ? baseline : undefined);
  const fast = best(standard.filter(m => m.role === 'fast' && m !== think));
  return { fast: fast?.id, think: think?.id };
}

export function gatewayCatalog({ url, key, telemetry, ollama = false, fetcher = globalThis.fetch, now = Date.now }) {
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
          cached = selectCatalogModels(await response.json(), { ollama, telemetry });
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

export function quotaFamily(provider, role, catalog = provider.catalog) {
  if (catalog && !['fast', 'think'].includes(role)) {
    const base = id => String(id).trim().toLowerCase().replace(/\s*\([^)]*\)$/, '');
    const model = base(role);
    const roles = catalog.roles ?? catalog.tiers ?? catalog;
    const direct = (Array.isArray(catalog.order) ? catalog.order : []).find(row => row?.id && base(row.id) === model);
    if (direct?.family || direct?.role) return `${provider.id}|${direct.family ?? provider.quotaFamilies?.[direct.role] ?? direct.role}`;
    const match = [...new Set([...Object.keys(roles), ...Object.keys(catalog.order ?? {})])].find(key => [...[roles[key]].flat(), ...[catalog.order?.[key]].flat()]
      .some(id => id && base(id) === model));
    if (match) return `${provider.id}|${provider.quotaFamilies?.[match] ?? match}`;
  }
  if (role !== 'fast' && role !== 'think') throw new Error('Unknown inference role');
  return `${provider.id}|${provider.quotaFamilies?.[role] ?? role}`;
}
