import { configuredProviders, registerNode } from './index.js';
import { loadBlueprints, wireLocal } from './harness-provision.js';

export async function setupProvider(kind, options = {}) {
  if (kind === 'node') return registerNode(options.action, options.id, options.spec, options);
  if (kind === 'agent') {
    const blueprints = await loadBlueprints(options.blueprintsFile);
    if (!Object.hasOwn(blueprints, options.id)) throw new Error(`No blueprint for ${options.id}`);
    return wireLocal(options.id, blueprints[options.id], options);
  }
  if (kind === 'inference') {
    const providers = configuredProviders(options.env).map(({ id, tiers }) => ({ id, tiers }));
    return options.id
      ? { status: providers.some(provider => provider.id === options.id) ? 'configured' : 'missing_environment', id: options.id }
      : providers;
  }
  throw new Error(`Unsupported provider setup: ${kind}`);
}
