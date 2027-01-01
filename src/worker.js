import { childEnvironment, inferenceStates } from './inference-policy.js';
import { accountState } from './account-policy.js';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { checkDispatch, loadProjectPolicies } from './autonomy-gate.js';
import { accountPolicies, runtimeOptions, isDeterministicRead } from './runtime-options.js';
import { cliName, detectClis, runCli } from './cli-runner.js';
import { orderProviders, route, engineDirective, classifyCapability, configuredProviders, createDualTokenBank, failover, loadEnv, checkNodeEligibility, loadBlueprints, workspaceFreeDiskBytes, preferCapability, Ledger, resolveTier0, WarmWorkerPool } from './index.js';

// Default strengths of locally installed coding tools.
const CLI_CAPABILITIES = { claude: ['code_heavy', 'long_doc'], codex: ['code_heavy'], gemini: ['visual_ui', 'long_doc'], agy: ['visual_ui', 'long_doc'] };

export function createWorker({ token = process.env.WORKER_TOKEN, workspace = process.env.WORKSPACE || process.cwd(), maxConcurrency = Number(process.env.WORKER_CONCURRENCY || 1), execute, providerStates: defaults, accountFile, frontier_pool, scorecard, headroom, inferenceProviders, ledger, pool = new WarmWorkerPool(), readSources,
  blueprints, kind = process.env.WORKER_KIND || 'cloud', detect = detectClis, run = runCli,
  projects = process.env.PROJECTS_CONFIG ? loadProjectPolicies(process.env.PROJECTS_CONFIG) : {} } = {}) {
  if (!token) throw new Error('WORKER_TOKEN is required');
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) throw new Error('Invalid worker concurrency');
  if (!['cloud', 'pc', 'local'].includes(kind)) throw new Error('Invalid worker kind');
  const apis = () => inferenceProviders ?? configuredProviders();
  const tokenBank = createDualTokenBank({ frontier_pool });
  let active = 0;
  const send = (res, status, body) => { res.writeHead(status, {'content-type':'application/json', 'cache-control':'no-store'}); res.end(JSON.stringify(body)); };
  const authorized = value => { const a = Buffer.from(value || ''), b = Buffer.from(`Bearer ${token}`); return a.length === b.length && timingSafeEqual(a,b); };
  const server = http.createServer(async (req,res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') {
        const providerStates = await accountPolicies(accountFile, defaults);
        const clis = await detect();
        const heavyLoadCap = Number(process.env.HEAVY_LOAD_CAP);
        const lightLoadCap = Number(process.env.LIGHT_LOAD_CAP);
        return send(res,200,{
          healthy:true,
          freeBytes:os.freemem(),
          freeDiskBytes:await workspaceFreeDiskBytes(workspace),
          totalBytes:os.totalmem(),
          freeMb:Math.floor(os.freemem()/1048576),
          totalMb:Math.floor(os.totalmem()/1048576),
          loadAvg1m:os.loadavg()[0] || 0,
          ...(Number.isFinite(heavyLoadCap) && heavyLoadCap > 0 && { heavyLoadCap }),
          ...(Number.isFinite(lightLoadCap) && lightLoadCap > 0 && { lightLoadCap }),
          running:active,
          active,
          maxConcurrency,
          capabilities:{
            clis:clis.map(c=>cliName(c.name)).filter(name => enabled(providerStates, 'cli:' + name) && accountState(blueprints?.[name] ?? {}) !== 'locked'),
            providers:apis().filter(p => enabled(providerStates, p.id) && accountState(p) !== 'locked').map(p=>p.id),
          },
        });
      }
      if (req.method !== 'POST' || req.url !== '/run') return send(res,404,{error:'Not found'});
      if (!authorized(req.headers.authorization)) return send(res,401,{error:'Unauthorized'});
      if (active >= maxConcurrency) return send(res,503,{error:'Worker is at capacity', code:'CAPACITY_REJECTED'});
      active++;
      try {
        let body = ''; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 1024*1024) return send(res,413,{error:'Request too large'}); }
        let job; try { job=JSON.parse(body); } catch { return send(res,400,{error:'Invalid JSON'}); }
        if (!job || typeof job.prompt !== 'string' || !job.prompt.trim()) return send(res,400,{error:'A prompt is required'});
        if (job.background === true) {
          const verdict = checkDispatch({ project: job.project, background: true, projects, approval: job.approval });
          if (!verdict.allowed) return send(res,403,{error:verdict.reason, code:verdict.code});
        }
        const result = execute ? await execute(job) : await executeJob(job, workspace, { providerStates: defaults, accountFile, scorecard, headroom, inferenceProviders: apis(), tokenBank, ledger, pool, readSources, blueprints, kind, detect, run });
        return send(res,200,{result});
      } finally { active--; }
    } catch (e) { if (!res.headersSent) send(res,500,{error:e.message}); }
  });
  server.once('close', () => void pool.close());
  return server;
}
function enabled(states, id) {
  if (inferenceStates(process.env)[id] === 'off') return false;
  const policy = states?.[id];
  return policy !== false && (typeof policy !== 'object' || accountState(policy) !== 'locked');
}

const processTokenBank = createDualTokenBank();

export async function executeJob(job, workspace, {
  providerStates: defaults, accountFile, scorecard, headroom, inferenceProviders, ledger = new Ledger(), pool, readSources, blueprints,
  tokenBank = processTokenBank, kind = 'local', detect = detectClis, run = runCli,
} = {}) {
  const providerStates = await accountPolicies(accountFile, defaults);
  const { engine, named } = job.engine === undefined
    ? engineDirective(job.prompt)
    : engineDirective('', job.engine);
  const tier = route(job.prompt, job.mode ?? 'auto');
  if (tier === 'fast' && !named && !job.hasContext && isDeterministicRead(job.prompt)) {
    const read = await resolveTier0(job.prompt, { dataDir: path.join(workspace, 'data'), sources: readSources });
    if (read) return read.answer;
  }

  const timeoutMs = job.timeoutMs ?? 120_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3600_000) throw new Error('Invalid timeout');
  const options = { scorecard, headroom, agentic: job.agentic === true, ledger, mode: tier, engine, pool, tokenBank, timeoutMs: Math.min(timeoutMs, 15_000) };
  const cliTimeoutMs = !named && tier === 'fast' ? Math.min(timeoutMs, 30_000) : timeoutMs;
  const apis = () => (inferenceProviders ?? configuredProviders()).filter(provider => enabled(providerStates, provider.id))
    .map(provider => providerStates?.[provider.id]?.state === 'reserve' ? { ...provider, state: 'reserve' } : provider);
  if (engine === 'inference') return (await failover(apis(), job.prompt, { ...options, mode: job.autoTier ? 'auto' : job.mode ?? 'auto' })).result;

  const { capability } = classifyCapability(job.prompt, job.capability ?? 'auto');
  const installed = await detect();
  const specs = blueprints ?? await loadBlueprints();
  const commands = new Set();
  const names = new Set();
  const health = { freeBytes: os.freemem(), freeDiskBytes: await workspaceFreeDiskBytes(workspace) };
  const clis = orderProviders(installed.flatMap(cli => {
    const name = cliName(cli.name);
    const id = 'cli:' + name;
    if ((named && name !== engine) || names.has(name) || commands.has(cli.executable) || !enabled(providerStates, id) ||
        (specs[name] && !checkNodeEligibility({ kind }, specs[name], health).eligible)) return [];
    names.add(name);
    commands.add(cli.executable);
    return [{
      ...specs[name], ...providerStates?.[id], id, type: 'cli', capabilities: CLI_CAPABILITIES[name] ?? [],
      run: async prompt => (await run(prompt, { workspace, timeoutMs: cliTimeoutMs, command: cli.name, env: childEnvironment(process.env, providerStates) })).stdout,
    }];
  }), { engine });

  if (tier === 'think') {
    if (!clis.length) throw new Error('No eligible coding CLI available');
    const preferred = named || engine === 'default-order' ? clis :
      await preferCapability(clis, capability, { tier, available: id => ledger.available(id) });
    return (await failover(preferred.slice(0, 1), job.prompt, options)).result;
  }
  return (await failover(named ? clis : [...clis, ...apis()], job.prompt, { ...options, capability })).result;
}
let isEntrypoint = false;
try {
  isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
} catch {}
if (isEntrypoint) {
  await loadEnv();
  const server = createWorker(await runtimeOptions());
  server.listen(Number(process.env.WORKER_PORT || 8787), process.env.WORKER_HOST || '127.0.0.1',()=>console.log(`Worker listening on ${server.address().address}:${server.address().port}`));
}
