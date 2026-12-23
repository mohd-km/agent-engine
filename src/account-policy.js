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
