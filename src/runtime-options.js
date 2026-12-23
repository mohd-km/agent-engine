import { readFile } from 'node:fs/promises';
import { accountState } from './account-policy.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const directReads = /^(?:(?:show|list|check|read) (?:me )?(?:my |the )?(?:active |pending |current |recent |upcoming )?(?:tasks|queue|calendar|schedule|meetings|agenda|events|trail|logs?|todos?|checklist|shopping list|deliveries|packages|shipments|orders)(?: today)?|(?:sync|node) health|(?:check )?(?:sync |node )?health status|(?:check )?heartbeat status)[?.!]?$/i;

export function isDeterministicRead(prompt) {
  return typeof prompt === 'string' && directReads.test(prompt.trim());
}

export async function runtimeOptions(env = process.env) {
  const accountFile = env.AGENT_ACCOUNTS;
  if (!env.AGENT_RUNTIME_MODULE) return accountFile ? { accountFile } : {};
  const { default: options } = await import(pathToFileURL(resolve(env.AGENT_RUNTIME_MODULE)).href);
  if (!options || typeof options !== 'object') throw new Error('Runtime module must export an options object');
  const { providerStates, readSources, scorecard, headroom, frontier_pool } = options;
  if (providerStates !== undefined && (!providerStates || typeof providerStates !== 'object' ||
      Array.isArray(providerStates) || !Object.values(providerStates).every(value => typeof value === 'boolean'))) {
    throw new Error('Provider states must be boolean enable/disable values');
  }
  return { providerStates, readSources, accountFile, scorecard, headroom, frontier_pool };
}

// Reload the local registry at each dispatch so a lock takes effect without a restart.
export async function accountPolicies(file, defaults = {}) {
  if (!file) return defaults;
  const rows = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(rows)) throw new Error('Expected an account array');
  const policies = Object.assign(Object.create(null), defaults);
  const seen = new Set();
  for (const row of rows) {
    if (!row?.id || typeof row.id !== 'string' || seen.has(row.id)) throw new Error('Invalid or duplicate account id');
    seen.add(row.id);
    if (policies[row.id] === false || accountState(policies[row.id] ?? {}) === 'locked') continue;
    policies[row.id] = { state: accountState(row), owner_locked: row.owner_locked, subscription_policy: row.subscription_policy };
  }
  return policies;
}
