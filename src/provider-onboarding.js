import { changeInferencePolicy } from './inference-policy.js';
import { accountPolicies } from './runtime-options.js';
import { configuredProviders, registerNode } from './index.js';
import { loadBlueprints, wireLocal } from './harness-provision.js';

export async function setupProvider(kind, options = {}) {
  if (kind === 'node') return registerNode(options.action, options.id, options.spec, options);
  if (kind === 'agent') {
    const policy = (await accountPolicies(options.accountFile ?? process.env.AGENT_ACCOUNTS))['cli:' + options.id];
    if (policy?.state === 'locked') return { status: 'blocked', reason: 'locked' };
    if (options.custom) {
      const state = options.targetState ?? options.state ?? 'active';
      if (!['active', 'locked', 'reserve'].includes(state) || !/^[a-z][a-z0-9_-]*$/i.test(options.id ?? '')) throw new Error('Invalid agent');
      const record = { id: options.id, state, ...(options.cost && { cost: options.cost }) };
      if (options.apply) await options.saveAgent(record);
      return { status: options.apply ? 'created' : 'planned', agent: record };
    }
    if ((options.targetState ?? options.state) === 'locked') return { status: 'locked', state: 'locked' };
    const blueprints = await loadBlueprints(options.blueprintsFile);
    if (!Object.hasOwn(blueprints, options.id)) throw new Error(`No blueprint for ${options.id}`);
    return wireLocal(options.id, blueprints[options.id], options);
  }
  if (kind === 'inference') {
    if (options.action) return changeInferencePolicy(options.env ?? process.env, options);
    const providers = configuredProviders(options.env).map(({ id, tiers }) => ({ id, tiers }));
    return options.id
      ? { status: providers.some(provider => provider.id === options.id) ? 'configured' : 'missing_environment', id: options.id }
      : providers;
  }
  throw new Error(`Unsupported provider setup: ${kind}`);
}
