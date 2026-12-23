export const prefixes = new Map([
    ['openai', 'OPENAI'],
    ['anthropic', 'ANTHROPIC'],
    ['gemini', 'GEMINI'],
    ['openrouter', 'OPENROUTER'],
    ['vercel-gateway', 'AI_GATEWAY'],
    ['cloudflare_ai', 'CLOUDFLARE_AI'],
    ['nvidia', 'NVIDIA'],
    ['groq', 'GROQ'],
    ['sambanova', 'SAMBANOVA'],
    ['openai-compatible', 'OPENAI_COMPATIBLE'],
    ['cloud-node', 'CLOUD_NODE'],
    ['ollama', 'OLLAMA'],
]);
const canonical = id => id === 'vercel_gateway' ? 'vercel-gateway' : id;
function validate(id, state) {
  if (!prefixes.has(id)) throw new Error('Unknown inference provider');
  if (!['active', 'reserve', 'off'].includes(state)) throw new Error('Expected active, reserve, or off');
}

export function inferenceStates(env) {
  const states = Object.create(null);
  const input = JSON.parse(env.INFERENCE_POLICY || '{}');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid inference policy');
  for (const [key, state] of Object.entries(input)) {
    const id = canonical(key);
    validate(id, state);
    states[id] = state;
  }
  return states;
}

export function changeInferencePolicy(env, { action, id, state }) {
  id = canonical(id);
  if (!['add', 'update', 'remove'].includes(action)) throw new Error('Unknown policy action');
  if (action === 'remove') state = 'off';
  validate(id, state);
  const states = inferenceStates(env);
  states[id] = state;
  env.INFERENCE_POLICY = JSON.stringify(states);
  if (['openrouter', 'vercel-gateway'].includes(id)) {
    env.GATEWAY_POLICY = JSON.stringify({ openrouter: states.openrouter ?? 'active',
      vercel_gateway: states['vercel-gateway'] ?? 'active' });
  }
  return states;
}

export function childEnvironment(env, accounts = {}) {
  const copy = { ...env };
  const states = inferenceStates(env);
  for (const [id, prefix] of prefixes) {
    const account = accounts?.[id];
    if (states[id] === 'off' || account === false || ['off', 'locked'].includes(account?.state)) {
      delete copy[prefix + '_API_KEY'];
      if (id === 'vercel-gateway') delete copy.VERCEL_GATEWAY_API_KEY;
      if (id === 'gemini') delete copy.GOOGLE_API_KEY;
    }
  }
  return copy;
}

export function validateModel(env, id, model, catalog) {
  id = canonical(id);
  validate(id, inferenceStates(env)[id] ?? 'active');
  if (inferenceStates(env)[id] === 'off') throw new Error('Disabled by inference policy');
  if (!model || !Object.values(catalog).includes(model)) throw new Error('Unknown model');
  return model;
}
