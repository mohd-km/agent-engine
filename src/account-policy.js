const states = new Set(['active', 'reserve', 'off', 'locked']);

export function accountState(account, now = Date.now()) {
  if (ownerLocked(account) || account.subscription_status === 'dormant' || account.locked || account.expired || account.pendingSignIn) return 'locked';
  if (account.ends) {
    const endsMs = typeof account.ends === 'number' ? account.ends : Date.parse(account.ends);
    if (Number.isFinite(endsMs) && now >= endsMs) return 'locked';
  }
  const state = String(account.state ?? (account.lastResort ? 'reserve' : 'active')).toLowerCase();
  if (!states.has(state)) throw new Error(`Invalid state for account ${account.id}`);
  return state === 'off' ? 'locked' : state;
}

export function ownerLocked(account) {
  return account?.ownerLocked === true || account?.owner_locked === true || account?.subscription_policy === 'owner_locked';
}

export function assertMutable(account) {
  if (ownerLocked(account)) throw new Error('Account is owner_locked');
}

// Only consume local status records. A renewal requires a fresh, verified sign-in.
export function sharedWatch(accounts, observations, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  return accounts.map(account => {
    if (ownerLocked(account) || account.subscription_policy !== 'shared_watch' ||
        account.checkedDay >= day || !Object.hasOwn(observations, account.id)) return account;
    const signal = observations[account.id];
    const checked = { ...account, checkedDay: day };
    if (!signal || signal.at > now || !(signal.at >= Date.parse(day))) return account;
    if (signal.status === 'expired' && ['active', 'reserve'].includes(account.state)) {
      return { ...checked, restoreState: account.state, state: 'locked', subscription_status: 'dormant' };
    }
    if (account.state === 'locked' && account.subscription_status === 'dormant' &&
        signal.status === 'renewed' && signal.verified === true && !account.pendingSignIn &&
        (!account.ends || Date.parse(signal.ends) > now)) {
      return { ...checked, state: account.restoreState === 'reserve' ? 'reserve' : 'active',
        expired: false, ends: signal.ends ?? null, subscription_status: 'active' };
    }
    return checked;
  });
}

export function updateProfile(profiles, account, state) {
  assertMutable(account);
  if (!['active', 'reserve', 'locked'].includes(state)) throw new Error('Invalid state');
  if (!account.harness || !account.sub) throw new Error('Harness and subject required');
  return profiles.map(profile => {
    if (profile.harness !== account.harness || profile.sub !== account.sub) return profile;
    assertMutable(profile);
    return { ...profile, state };
  });
}
