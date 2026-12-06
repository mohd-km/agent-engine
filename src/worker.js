import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { detectClis, runCli } from './cli-runner.js';
import { route, engineDirective, classifyCapability, configuredProviders, failover, loadEnv, preferCapability, Ledger } from './index.js';

// Default strengths for detected coding tools. Configured accounts set their own `capabilities`.
const CLI_CAPABILITIES = { claude: ['code_heavy', 'long_doc'], codex: ['code_heavy'], gemini: ['visual_ui', 'long_doc'], agy: ['visual_ui', 'long_doc'] };

export function createWorker({ token = process.env.WORKER_TOKEN, workspace = process.env.WORKSPACE || process.cwd(), maxConcurrency = Number(process.env.WORKER_CONCURRENCY || 1), execute, fastAccounts, ledger } = {}) {
  if (!token) throw new Error('WORKER_TOKEN is required');
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) throw new Error('Invalid worker concurrency');
  let active = 0;
  const send = (res, status, body) => { res.writeHead(status, {'content-type':'application/json', 'cache-control':'no-store'}); res.end(JSON.stringify(body)); };
  const authorized = value => { const a = Buffer.from(value || ''), b = Buffer.from(`Bearer ${token}`); return a.length === b.length && timingSafeEqual(a,b); };
  return http.createServer(async (req,res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') {
        const clis = await detectClis();
        const heavyLoadCap = Number(process.env.HEAVY_LOAD_CAP);
        const lightLoadCap = Number(process.env.LIGHT_LOAD_CAP);
        return send(res,200,{
          healthy:true,
          freeBytes:os.freemem(),
          totalBytes:os.totalmem(),
          freeMb:Math.floor(os.freemem()/1048576),
          totalMb:Math.floor(os.totalmem()/1048576),
          loadAvg1m:os.loadavg()[0] || 0,
          ...(Number.isFinite(heavyLoadCap) && heavyLoadCap > 0 && { heavyLoadCap }),
          ...(Number.isFinite(lightLoadCap) && lightLoadCap > 0 && { lightLoadCap }),
          running:active,
          active,
          maxConcurrency,
          capabilities:{ clis:clis.map(c=>c.name), providers:configuredProviders().map(p=>p.id) },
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
        const result = execute ? await execute(job) : await executeJob(job, workspace, { fastAccounts, ledger });
        return send(res,200,{result});
      } finally { active--; }
    } catch (e) { if (!res.headersSent) send(res,500,{error:e.message}); }
  });
}
export async function executeJob(job, workspace, { fastAccounts = [], ledger } = {}) {
  const { engine, named } = job.engine === undefined
    ? engineDirective(job.prompt)
    : engineDirective('', job.engine);
  const tier = route(job.prompt, job.mode);
  const { capability } = classifyCapability(job.prompt, job.capability ?? 'auto');
  const options = { workspace, timeoutMs: job.timeoutMs ?? 120000 };
  const clis = named ? [{ name: engine }] : await detectClis();
  const uniqueClis = clis.filter((cli, index) =>
    clis.findIndex(candidate => candidate.executable === cli.executable) === index);
  const accounts = uniqueClis.map(cli => {
    const name = path.basename(cli.name).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
    return {
      id: 'cli:' + name,
      capabilities: CLI_CAPABILITIES[name] || [],
      run: async prompt => (await runCli(prompt, { ...options, command: cli.name })).stdout,
    };
  });

  if (tier === 'think') {
    if (!accounts.length) throw new Error('No coding CLI available; API fallback requires mode fast');
    const quota = ledger ?? new Ledger();
    const preferred = await preferCapability(accounts, engine === 'auto' ? capability : 'general', { tier, available: id => quota.available(id) });
    return (await failover(preferred.slice(0, 1), job.prompt, { ledger: quota, mode: tier })).result;
  }
  const configured = fastAccounts.filter(account => !named || account.engine === engine);
  // API providers are the default only when no coding CLI is installed.
  const providers = [...configured, ...(accounts.length ? accounts : configuredProviders())];
  return (await failover(providers, job.prompt, { ledger, mode: tier, recipe: job.recipe, capability, engine })).result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await loadEnv();
  const server=createWorker();
  server.listen(Number(process.env.WORKER_PORT || 8787), process.env.WORKER_HOST || '127.0.0.1',()=>console.log(`Worker listening on ${server.address().address}:${server.address().port}`));
}
