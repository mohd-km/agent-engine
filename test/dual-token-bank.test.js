import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { apiProvider, classifyTier, configuredProviders, createDualTokenBank, failover, gatewayCatalog, checkNodeEligibility, probeAccount,
  quotaFamily, selectCatalogModels } from '../src/index.js';
import { configuredCredit } from '../src/dual-token-bank.js';
import { effectiveCost, totalCost } from '../showcase/engine-cost.js';

test('banks rotate independently and never spill into the other role', () => {
  const bank = createDualTokenBank();
  const providers = [
    { id: 'one', tiers: ['fast', 'think'] },
    { id: 'two', tiers: ['fast'] },
    { id: 'three', tiers: ['think'] },
  ];
  const choose = role => bank.order(providers, role)[0].id;
  assert.deepEqual(['fast', 'fast', 'think', 'fast', 'think', 'think'].map(choose),
    ['one', 'two', 'one', 'one', 'three', 'one']);
});

test('soonest expiring explicit grant wins, reservations share balances, and expired credit loses priority', () => {
  let now = 0;
  const bank = createDualTokenBank({ now: () => now });
  const credit = (id, tokens, expiresAt) => ({ id, freeCredit: { tokens, expiresAt } });
  const providers = [{ id: 'plain' }, credit('later', 200, 30), credit('soon', 110, 10)];
  const choose = role => bank.order(providers, role, 100)[0].id;
  assert.equal(choose('fast'), 'soon');
  const settle = bank.reserve(providers[2], 100);
  assert.equal(choose('think'), 'later');
  settle(5);
  settle(100);
  assert.equal(choose('think'), 'soon');
  now = 10;
  assert.equal(choose('fast'), 'later');
  now = 30;
  assert.equal(choose('think'), 'plain');
  assert.equal(configuredCredit({ X_FREE_CREDIT_TOKENS: '20', X_FREE_CREDIT_EXPIRES_AT: 'soon' }, 'X'), undefined);
  assert.equal(configuredCredit({ X_FREE_CREDIT_TOKENS: '20', X_FREE_CREDIT_EXPIRES_AT: '2030-02-31T00:00:00Z' }, 'X'), undefined);
  assert.deepEqual(configuredCredit({ X_FREE_CREDIT_TOKENS: '20', X_FREE_CREDIT_EXPIRES_AT: '2030-02-01T00:00:00Z' }, 'X'),
    { tokens: 20, expiresAt: Date.UTC(2030, 1, 1) });
});

test('parallel inference calls spread and quotas are scoped to configured role families', async () => {
  const bank = createDualTokenBank({ now: () => 0 });
  const calls = [];
  const ledger = { available: async () => true };
  const make = id => ({ id, type: 'api', tiers: ['fast', 'think'], async run(_, role) {
    calls.push([id, role]);
    return id;
  } });
  const providers = [make('alpha'), make('beta')];
  const run = text => failover(providers, text, { engine: 'inference', ledger, tokenBank: bank });
  await Promise.all([run('Say hello'), run('Say goodbye'), run('Say yes'), run('Say no')]);
  await run('Design the migration and then verify the rollback plan.');
  assert.deepEqual(calls, [['alpha', 'fast'], ['beta', 'fast'], ['alpha', 'fast'], ['beta', 'fast'], ['alpha', 'think']]);
  assert.equal(quotaFamily(providers[0], 'fast'), 'alpha|fast');
  assert.equal(quotaFamily({ id: 'alpha', quotaFamilies: { fast: 'shared', think: 'shared' } }, 'think'), 'alpha|shared');
  assert.equal(classifyTier('Translate this phrase into French').tier, 'fast');
  assert.equal(classifyTier('Implement the migration and then verify the rollback.').tier, 'think');
  assert.equal(classifyTier('Design a database migration', 'fast').tier, 'fast');
});

test('configured gateways discover and use current role models from official catalog endpoints', async () => {
  const calls = [];
  const fetcher = async (input, options) => {
    const url = new URL(input);
    calls.push([url.href, options]);
    if (url.pathname === '/api/tags') return Response.json({ models: [{ name: 'qwen3:8b' }, { name: 'qwen3-coder:30b' }] });
    if (url.pathname.endsWith('/models')) return Response.json({ data: [
      { id: 'sample/image-gen', type: 'image' },
      { id: 'sample/pro', pricing: { input: '2', output: '4' }, reasoning_options: [{ type: 'effort' }] },
      { id: 'sample/flash', pricing: { input: '1', output: '1' } },
    ] });
    if (url.pathname === '/api/generate') return Response.json({ response: JSON.parse(options.body).model });
    return Response.json({ choices: [{ message: { content: JSON.parse(options.body).model } }] });
  };
  const providers = configuredProviders({ OPENROUTER_API_KEY: 'test', AI_GATEWAY_API_KEY: 'test',
    GROQ_API_KEY: 'test', SAMBANOVA_API_KEY: 'test', OLLAMA_DISCOVER_MODELS: '1',
    CLOUD_NODE_API_KEY: 'test', CLOUD_NODE_BASE_URL: 'https://worker.example/v1',
    OPENAI_COMPATIBLE_API_KEY: 'test', OPENAI_COMPATIBLE_BASE_URL: 'https://compatible.example/v1' }, { fetcher });
  assert.equal(providers.length, 7);
  for (const provider of providers) {
    assert.equal(await provider.run('Test', 'fast'), provider.id === 'ollama' ? 'qwen3:8b' : 'sample/flash');
    assert.equal(await provider.run('Test', 'think'), provider.id === 'ollama' ? 'qwen3-coder:30b' : 'sample/pro');
  }
  assert.deepEqual(calls.filter(([url]) => url.endsWith('/models') || url.endsWith('/tags')).map(([url]) => url), [
    'https://openrouter.ai/api/v1/models', 'https://ai-gateway.vercel.sh/v1/models',
    'https://api.groq.com/openai/v1/models', 'https://api.sambanova.ai/v1/models',
    'https://compatible.example/v1/models', 'https://worker.example/v1/models', 'http://127.0.0.1:11434/api/tags',
  ]);
  assert.equal(selectCatalogModels({ data: [{ id: 'sample/think' }] }).fast, undefined);
});

test('pinned model bypasses discovery and usage updates the reserved balance', async () => {
  const provider = apiProvider({ id: 'openrouter', key: 'sample', fastModel: 'pinned', discover: true,
    fetcher: async (url, options) => {
      assert.match(url, /\/chat\/completions$/);
      assert.equal(JSON.parse(options.body).model, 'pinned');
      return Response.json({ choices: [{ message: { content: 'ok' } }], usage: { total_tokens: 31 } });
    } });
  const usage = [];
  assert.equal(await provider.run('Sample', 'fast', { onUsage: value => usage.push(value) }), 'ok');
  assert.deepEqual(usage, [31]);
});

test('catalog coalesces refresh and uses the last catalog after an outage', async () => {
  let now = 0;
  let calls = 0;
  const catalog = gatewayCatalog({ url: 'https://fixture.example/v1/models', now: () => now,
    fetcher: async () => ++calls === 1 ? Response.json({ data: [{ id: 'flash' }] }) : new Response('', { status: 503 }) });
  assert.deepEqual(await Promise.all([catalog(), catalog()]), [{ fast: 'flash', think: undefined }, { fast: 'flash', think: undefined }]);
  assert.equal(calls, 1);
  now = 15 * 60_000;
  assert.equal((await catalog()).fast, 'flash');
  assert.equal(calls, 2);
});

test('local provisioning defers offline nodes and rejects a misleading login status', async () => {
  const capacity = { freeBytes: 2 ** 34, freeDiskBytes: 2 ** 40 };
  assert.deepEqual(checkNodeEligibility({ kind: 'cloud', online: false },
    { minCloudRamGb: 4, minDiskGb: 10 }, capacity), { eligible: false, reasons: ['Node is offline'] });
  const blueprint = { healthProbe: { cmd: 'fixture', args: [], okPattern: '^Logged in' } };
  assert.equal(await probeAccount(blueprint, { platform: 'linux',
    run: async () => ({ stdout: 'Logged in\nToken expired' }) }), false);
});

test('showcase exposes both currency denominations, share controls and the three cost bars', () => {
  const app = readFileSync(new URL('../showcase/app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../showcase/index.html', import.meta.url), 'utf8');
  assert.match(app, /\['INR', '₹'\], \['USD', '\$'\]/);
  assert.match(app, /Shared account/);
  assert.match(app, /Share %/);
  assert.deepEqual([...html.matchAll(/aria-controls="([a-z]+)-cost"/g)].map(match => match[1]), ['inference', 'nodes', 'agents']);
  assert.deepEqual(effectiveCost({ monthly: 850, currency: 'INR', share: 50 }), { inr: 425, usd: 5 });
  assert.deepEqual(totalCost([{ state: 'active', cost: { monthly: 10, currency: 'USD', share: 50 } }]), { inr: 425, usd: 5 });
  assert.equal(readFileSync(new URL('../src/dual-token-bank.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../showcase/dual-token-bank.js', import.meta.url), 'utf8'));
});

test('tracked release text excludes private integrations and identifiers', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const terms = [['fetch', 'AvailableModels'], ['mkm', '-token-', 'mirror'], ['mkm-', 'antigravity-', 'oauth'],
    ['mirror', 'Auth'], ['ni', 'haf'], ['ag', 'y-'], ['mr.', 'mohammed.', 'km'],
    ['Personal Operating', ' System'], ['civilization.', 'mohammed-km.in'],
    ['mkm-', 'cloud'], ['mkm-', 'pc']].map(parts => parts.join('').toLowerCase());
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  assert.ok(files.includes('showcase/app.js'));
  for (const file of files.split('\0').filter(name => /\.(?:html|css|m?js|json|md|example|svg)$/.test(name))) {
    const content = readFileSync(new URL(file, new URL('../', import.meta.url)), 'utf8').toLowerCase();
    assert.doesNotMatch(content, /\bmr\.[a-z]+\.[a-z]+\b|[\w.+-]+@(?:gmail|outlook|yahoo)\.com/i, `Personal identifier in ${file}`);
    for (const term of terms) assert.ok(!content.includes(term), `Private string in ${file}`);
  }
});
