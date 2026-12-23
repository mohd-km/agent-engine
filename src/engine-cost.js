import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { INR_PER_USD, totalCost } from '../showcase/engine-cost.js';

export async function exchangeRate({ file = join('data', 'fx-rate-cache.json'), fetcher = fetch, now = Date.now } = {}) {
  let rate = INR_PER_USD;
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (Number.isFinite(saved.rate) && saved.rate > 0) {
      rate = saved.rate;
      const age = now() - saved.at;
      if (age >= 0 && age < 86400000) return rate;
    }
  } catch { /* Missing or malformed cache. */ }
  try {
    const response = await fetcher('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml',
      { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return rate;
    const xml = await response.text();
    const quote = code => Number(xml.match(new RegExp("currency=['\"]" + code + "['\"]\\s+rate=['\"]([0-9.]+)['\"]"))?.[1]);
    const live = quote('INR') / quote('USD');
    if (!Number.isFinite(live) || live <= 0) return rate;
    rate = live;
    await mkdir(dirname(file), { recursive: true });
    const temp = file + '.' + randomUUID();
    await writeFile(temp, JSON.stringify({ rate, at: now() }));
    await rename(temp, file);
  } catch { /* Offline or read-only filesystem. */ }
  return rate;
}

export async function summarizeCosts(groups, options) {
  const rate = await exchangeRate(options);
  const sections = Object.fromEntries(Object.entries(groups).map(([name, rows]) => [name, totalCost(rows, rate)]));
  return { rate, sections, totals: totalCost(Object.values(groups).flat(), rate) };
}
