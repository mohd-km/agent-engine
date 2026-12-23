/** Process-local routing and accounting for explicitly supplied API credit grants. */
export function createDualTokenBank({ now = Date.now, frontier_pool = [] } = {}) {
  const rotated = { fast: new Map(), think: new Map() };
  const consumed = new Map();
  const completed = { fast: new Map(), think: new Map() };
  const reservations = new WeakMap();
  const ring = [...new Set(frontier_pool)];

  // All cursor changes are synchronous inside a worker. Admission spreads parallel
  // requests, while completion commits only the provider that actually answered.
  function nextRoundRobinRank(group, last) {
    const ids = [...new Set([...ring, ...group.map(p => p.id)])];
    const start = (ids.indexOf(last) + 1) % ids.length;
    return new Map(ids.map((id, i) => [id, (i - start + ids.length) % ids.length]));
  }

  function creditFor(provider) {
    const grant = provider.freeCredit;
    if (!grant || !Number.isSafeInteger(grant.tokens) || grant.tokens <= 0 ||
        !Number.isFinite(grant.expiresAt) || grant.expiresAt <= now()) return;
    const key = JSON.stringify([provider.id, grant.expiresAt]);
    const remaining = grant.tokens - (consumed.get(key) ?? 0);
    return { key, remaining, expiresAt: grant.expiresAt };
  }

  return {
    order(providers, role, estimatedTokens = 1, previous) {
      const cursor = rotated[role];
      if (!cursor) throw new Error('Unknown inference role');
      const buckets = new Map();
      const eligible = providers.filter(p => !p.ownerLocked && !p.owner_locked && p.subscription_policy !== 'owner_locked' &&
        p.subscription_status !== 'dormant' && !p.held && !p.cooling && !p.limited &&
        !p.expired && !p.pendingSignIn && !p.locked && (!p.tiers || p.tiers.includes(role)) &&
        ['active', 'reserve'].includes(p.state ?? 'active'));
      const active = eligible.filter(p => p.state !== 'reserve');
      for (const provider of active.length ? active : eligible) {
        const credit = creditFor(provider);
        const expiry = credit?.remaining >= estimatedTokens ? credit.expiresAt : Infinity;
        if (!buckets.has(expiry)) buckets.set(expiry, []);
        buckets.get(expiry).push(provider);
      }
      return [...buckets].sort(([a], [b]) => a - b).flatMap(([expiry, group], bucketIndex) => {
        const rank = nextRoundRobinRank(group, previous ?? cursor.get(expiry) ?? completed[role].get(expiry));
        group.sort((a, b) => rank.get(a.id) - rank.get(b.id));
        if (bucketIndex === 0) {
          cursor.set(expiry, group[0].id);
          const slots = reservations.get(group[0]) ?? {};
          slots[role] = expiry;
          reservations.set(group[0], slots);
        }
        return group;
      });
    },
    recordTier(role, provider) {
      const expiry = reservations.get(provider)?.[role] ?? Infinity;
      completed[role].set(expiry, provider.id);
      if (rotated[role].get(expiry) === provider.id) rotated[role].delete(expiry);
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
