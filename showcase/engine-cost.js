export const INR_PER_USD = 85;
const countedStates = new Set(['active', 'reserve', 'online', 'draining']);

function rawCost({ monthly = 0, currency = 'USD', share = 100 } = {}, rate) {
  if (!Number.isFinite(rate) || rate <= 0) throw new RangeError('Invalid exchange rate');
  if (!Number.isFinite(monthly) || monthly < 0 || !Number.isFinite(share) || share < 0 || share > 100) {
    throw new RangeError('Monthly cost must be nonnegative and share must be 0–100');
  }
  if (!['INR', 'USD'].includes(currency)) throw new RangeError('Currency must be INR or USD');
  const effective = monthly * (share / 100);
  return currency === 'USD' ? effective * rate : effective;
}

export function effectiveCost(cost, rate = INR_PER_USD) {
  const raw = rawCost(cost, rate);
  return { inr: Math.round(raw), usd: Math.round(raw / rate) };
}

export function countsTowardTotal(item) {
  return !item.ownerLocked && !item.owner_locked && item.subscription_policy !== 'owner_locked' &&
    item.subscription_status !== 'dormant' && countedStates.has(item.state) && !item.expired && !item.pendingSignIn && !item.retired;
}

export function totalCost(items, rate = INR_PER_USD) {
  const raw = items.filter(countsTowardTotal).reduce((sum, item) => sum + rawCost(item.cost, rate), 0);
  return effectiveCost({ monthly: raw, currency: 'INR' }, rate);
}
