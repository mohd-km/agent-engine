import http from 'node:http';
import os from 'node:os';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { detectClis, runCli } from './cli-runner.js';
import { route, engineDirective, configuredProviders, failover, loadEnv } from './index.js';

export function createWorker({ token = process.env.WORKER_TOKEN, workspace = process.env.WORKSPACE || process.cwd(), maxConcurrency = Number(process.env.WORKER_CONCURRENCY || 1), execute } = {}) {
  if (!token) throw new Error('WORKER_TOKEN is required');
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) throw new Error('Invalid worker concurrency');
  let active = 0;
  const send = (res, status, body) => { res.writeHead(status, {'content-type':'application/json', 'cache-control':'no-store'}); res.end(JSON.stringify(body)); };
  const authorized = value => { const a = Buffer.from(value || ''), b = Buffer.from(`Bearer ${token}`); return a.length === b.length && timingSafeEqual(a,b); };
  return http.createServer(async (req,res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') {
        const clis = await detectClis();
        return send(res,200,{ healthy:true, freeBytes:os.freemem(), totalBytes:os.totalmem(), freeMb:Math.floor(os.freemem()/1048576), totalMb:Math.floor(os.totalmem()/1048576), running:active, active, maxConcurrency, capabilities:{ clis:clis.map(c=>c.name), providers:configuredProviders().map(p=>p.id) } });
      }
      if (req.method !== 'POST' || req.url !== '/run') return send(res,404,{error:'Not found'});
      if (!authorized(req.headers.authorization)) return send(res,401,{error:'Unauthorized'});
      if (active >= maxConcurrency) return send(res,503,{error:'Worker is at capacity'});
      active++;
      try {
        let body = ''; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 1024*1024) return send(res,413,{error:'Request too large'}); }
        let job; try { job=JSON.parse(body); } catch { return send(res,400,{error:'Invalid JSON'}); }
        if (typeof job.prompt !== 'string' || !job.prompt.trim()) return send(res,400,{error:'A prompt is required'});
        const result = execute ? await execute(job) : await executeJob(job, workspace);
        return send(res,200,{result});
      } finally { active--; }
    } catch (e) { if (!res.headersSent) send(res,500,{error:e.message}); }
  });
}
export async function executeJob(job, workspace) {
  const { engine, named } = job.engine === undefined
    ? engineDirective(job.prompt)
    : engineDirective('', job.engine);
  const tier = route(job.prompt, job.mode);
  const options = { workspace, timeoutMs: job.timeoutMs ?? 120000 };
  if (named) return (await runCli(job.prompt, { ...options, command: engine })).stdout;

  const [cli] = await detectClis();
  if (cli) return (await runCli(job.prompt, { ...options, command: cli.name })).stdout;
  if (tier === 'fast') return (await failover(configuredProviders(), job.prompt, { mode: tier })).result;
  throw new Error('No coding CLI available; API fallback requires mode fast');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await loadEnv();
  const server=createWorker();
  server.listen(Number(process.env.WORKER_PORT || 8787), process.env.WORKER_HOST || '127.0.0.1',()=>console.log(`Worker listening on ${server.address().address}:${server.address().port}`));
}
