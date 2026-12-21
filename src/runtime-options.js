import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const directReads = /^(?:(?:show|list|check|read) (?:me )?(?:my |the )?(?:active |pending |current |recent |upcoming )?(?:tasks|queue|calendar|schedule|meetings|agenda|events|trail|logs?|todos?|checklist|shopping list|deliveries|packages|shipments|orders)(?: today)?|(?:sync|node) health|(?:check )?(?:sync |node )?health status|(?:check )?heartbeat status)[?.!]?$/i;

export function isDeterministicRead(prompt) {
  return typeof prompt === 'string' && directReads.test(prompt.trim());
}

export async function runtimeOptions(env = process.env) {
  if (!env.AGENT_RUNTIME_MODULE) return {};
  const { default: options } = await import(pathToFileURL(resolve(env.AGENT_RUNTIME_MODULE)).href);
  if (!options || typeof options !== 'object') throw new Error('Runtime module must export an options object');
  const { fastAccounts, accountPolicy, quota, readSources } = options;
  return { fastAccounts, accountPolicy, quota, readSources };
}
