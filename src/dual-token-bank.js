/** Process-local routing and accounting for explicitly supplied API credit grants. */
export function createDualTokenBank({ now = Date.now } = {}) {
  const rotated = { fast: new Map(), think: new Map() };
  const consumed = new Map();

  function creditFor(provider) {
    const grant = provider.freeCredit;
    if (!grant || !Number.isSafeInteger(grant.tokens) || grant.tokens <= 0 ||
        !Number.isFinite(grant.expiresAt) || grant.expiresAt <= now()) return;
    const key = JSON.stringify([provider.id, grant.expiresAt]);
    const remaining = grant.tokens - (consumed.get(key) ?? 0);
    return { key, remaining, expiresAt: grant.expiresAt };
  }

  return {
    order(providers, role, estimatedTokens = 1) {
      const cursor = rotated[role];
      if (!cursor) throw new Error('Unknown inference role');
      const buckets = new Map();
      for (const provider of providers) {
        if (provider.tiers && !provider.tiers.includes(role)) continue;
        const credit = creditFor(provider);
        const expiry = credit?.remaining >= estimatedTokens ? credit.expiresAt : Infinity;
        if (!buckets.has(expiry)) buckets.set(expiry, []);
        buckets.get(expiry).push(provider);
      }
      return [...buckets].sort(([a], [b]) => a - b).flatMap(([expiry, group], bucketIndex) => {
        const last = cursor.get(expiry);
        const start = (group.findIndex(provider => provider.id === last) + 1) % group.length;
        if (bucketIndex === 0) cursor.set(expiry, group[start].id);
        return [...group.slice(start), ...group.slice(0, start)];
      });
    },
    reserve(provider, estimatedTokens) {
      const credit = creditFor(provider);
      if (!credit || credit.remaining < estimatedTokens) return () => {};
      const debit = amount => consumed.set(credit.key, (consumed.get(credit.key) ?? 0) + amount);
      debit(estimatedTokens);
      let settled = false;
      return actualTokens => {
        if (settled) return;
        settled = true;
        if (Number.isSafeInteger(actualTokens) && actualTokens >= 0) debit(actualTokens - estimatedTokens);
      };
    },
  };
}

export function configuredCredit(env, prefix) {
  const tokens = Number(env[`${prefix}_FREE_CREDIT_TOKENS`]);
  const date = env[`${prefix}_FREE_CREDIT_EXPIRES_AT`] ?? '';
  const expiresAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(date) ? Date.parse(date) : NaN;
  if (!Number.isSafeInteger(tokens) || tokens <= 0 || !Number.isFinite(expiresAt) ||
      new Date(expiresAt).toISOString().replace('.000Z', 'Z') !== date.replace('.000Z', 'Z')) return undefined;
  return { tokens, expiresAt };
}
