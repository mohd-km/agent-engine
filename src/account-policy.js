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

function poolResetMs(account) {
  const src = account?.weekly || account;
  const ms = Number(src?.resetMs) || (src?.resetTime ? Date.parse(src.resetTime) : 0);
  return Number.isFinite(ms) && ms > 0 ? ms : Infinity;
}

export function poolHeadroomPct(account, now) {
  if (account?.weekly || account?.fiveHour) {
    const winPct = w => {
      if (!w || typeof w !== 'object') return null;
      const ms = Number(w.resetMs) || (w.resetTime ? Date.parse(w.resetTime) : 0);
      if (Number.isFinite(ms) && ms > 0 && ms <= now) return 100;
      if (w.disabled) return 0;
      const raw = w.remainingPct ?? w.quotaPct;
      return Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null;
    };
    const w = winPct(account.weekly);
    const f = winPct(account.fiveHour);
    if (w !== null && f !== null) return Math.min(w, f);
    return w !== null ? w : f;
  }
  const raw = account?.quotaPct ?? account?.remainingPct;
  return Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null;
}

/**
 * Select the best account generically by state ('active' before 'reserve', never 'locked').
 * Active accounts rank by effective headroom = min(5h, weekly) and soonest weekly reset.
 * Any account in state === 'reserve' is strictly blocked while any active account has headroom,
 * and requires confirmReserve === true even when all active accounts are exhausted or cooling.
 */
export function selectBestAccount(accounts = [], { now = Date.now(), confirmReserve = false } = {}) {
  const usable = accounts.filter(acc => {
    const st = accountState(acc, now);
    if (st === 'locked' || acc.cooling || acc.held || acc.limited) return false;
    const pct = poolHeadroomPct(acc, now);
    return pct === null || pct > 0;
  });
  const sortPool = list => [...list].sort((a, b) => {
    const pa = poolHeadroomPct(a, now);
    const pb = poolHeadroomPct(b, now);
    const lowDiff = Number(pa !== null && pa < 15) - Number(pb !== null && pb < 15);
    if (lowDiff !== 0) return lowDiff;
    if (pa !== null && pb !== null) {
      if (Math.abs(pa - pb) <= 25) {
        const ra = poolResetMs(a);
        const rb = poolResetMs(b);
        if (ra !== rb) return ra - rb;
      } else {
        return pb - pa;
      }
    }
    return (pb ?? -1) - (pa ?? -1);
  });

  const active = sortPool(usable.filter(acc => accountState(acc, now) === 'active'));
  if (active.length) return { account: active[0], state: 'active', blocked: false };

  const reserve = sortPool(usable.filter(acc => accountState(acc, now) === 'reserve'));
  if (!reserve.length) return { account: null, state: null, blocked: true, reason: 'No active or reserve accounts available.' };
  if (!confirmReserve) {
    return {
      account: null,
      candidate: reserve[0],
      state: 'reserve',
      blocked: true,
      reason: `Refusing to select reserve account ${reserve[0].id} without confirmReserve.`,
    };
  }
  return { account: reserve[0], state: 'reserve', blocked: false };
}
