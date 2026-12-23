export const INR_PER_USD = 85;
const countedStates = new Set(['active', 'reserve', 'online', 'draining']);

export function effectiveCost({ monthly = 0, currency = 'USD', share = 100 } = {}) {
  if (!Number.isFinite(monthly) || monthly < 0 || !Number.isFinite(share) || share < 0 || share > 100) {
    throw new RangeError('Monthly cost must be nonnegative and share must be 0–100');
  }
  if (!['INR', 'USD'].includes(currency)) throw new RangeError('Currency must be INR or USD');
  const effective = monthly * (share / 100);
  return currency === 'USD'
    ? { inr: Math.round(effective * INR_PER_USD), usd: Math.round(effective) }
    : { inr: Math.round(effective), usd: Math.round(effective / INR_PER_USD) };
}

export function countsTowardTotal(item) {
  return !item.owner_locked && item.subscription_policy !== 'owner_locked' &&
    item.subscription_status !== 'dormant' && countedStates.has(item.state) && !item.expired && !item.pendingSignIn && !item.retired;
}

export function totalCost(items) {
  return items.filter(countsTowardTotal).reduce((total, item) => {
    const { inr, usd } = effectiveCost(item.cost);
    return { inr: total.inr + inr, usd: total.usd + usd };
  }, { inr: 0, usd: 0 });
}
