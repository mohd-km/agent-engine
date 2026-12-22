const states = new Set(['active', 'reserve', 'off', 'locked']);

export function accountState(account, now = Date.now()) {
  if (account.locked || account.expired || account.pendingSignIn) return 'off';
  if (account.ends) {
    const endsMs = typeof account.ends === 'number' ? account.ends : Date.parse(account.ends);
    if (Number.isFinite(endsMs) && now >= endsMs) return 'off';
  }
  const state = String(account.state ?? (account.lastResort ? 'reserve' : 'active')).toLowerCase();
  if (!states.has(state)) throw new Error(`Invalid state for account ${account.id}`);
  return state === 'locked' ? 'off' : state;
}

export async function rankAccounts(accounts, { family, tier, quota, now, maxAgeMs = 300_000 } = {}) {
  const available = accounts.filter(account => accountState(account) !== 'off');
  const ranked = await Promise.all(available.map(async (account, index) => {
    const modelFamily = family ?? account.families?.[tier] ?? account.family;
    let snapshot;
    if (quota && modelFamily) {
      try { snapshot = await quota(account.accountId ?? account.id, modelFamily); }
      catch { /* Treat unavailable telemetry as unknown. */ }
    }
    const clock = now ?? Date.now();
    const fresh = snapshot && Number.isFinite(snapshot.observedAt) &&
      snapshot.observedAt <= clock && clock - snapshot.observedAt <= maxAgeMs &&
      Number.isFinite(snapshot.resetAt) && snapshot.resetAt > clock &&
      Number.isFinite(snapshot.remainingPercent) && snapshot.remainingPercent >= 0 && snapshot.remainingPercent <= 100;
    return {
      account, index, state: accountState(account), percent: fresh ? snapshot.remainingPercent : null,
      reset: fresh ? snapshot.resetAt : Infinity
    };
  }));
  function bucket({ percent }) {
    if (percent === null) return 1;
    return percent >= 15 ? 0 : percent === 0 ? 3 : 2;
  }
  return ranked.filter(row => row.percent !== 0).sort((a, b) =>
    Number(a.state === 'reserve') - Number(b.state === 'reserve') ||
    bucket(a) - bucket(b) ||
    (b.percent ?? 0) - (a.percent ?? 0) ||
    (a.reset === b.reset ? 0 : a.reset - b.reset) || a.index - b.index
  ).map(row => row.account);
}
