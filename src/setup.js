import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { detectClis } from './cli-runner.js';

export async function writeConfig({ directory=process.cwd(), workspace, cli, apiKey, workerUrl, workerToken, overwrite=false }) {
  if (!workspace) throw new Error('Workspace is required');
  if (!(await fs.stat(workspace)).isDirectory()) throw new Error('Workspace must be a directory');
  if (Boolean(workerUrl) !== Boolean(workerToken)) throw new Error('Worker URL and token must be supplied together');
  if (workerUrl && !['https:','http:'].includes(new URL(workerUrl).protocol)) throw new Error('Worker URL must use HTTP or HTTPS');
  const env = { WORKSPACE:path.resolve(workspace), ...(cli ? {CLI_CMD:cli} : {}), ...(apiKey ? {OPENAI_API_KEY:apiKey} : {}), ...(workerToken ? {WORKER_TOKEN:workerToken} : {}) };
  for (const value of Object.values(env)) if (/[\r\n]/.test(value)) throw new Error('Configuration values cannot contain newlines');
  const nodes=[{id:'local',kind:'local',tags:['cpu'],concurrency:1},...(workerUrl ? [{id:'worker',kind:'cloud',tags:['cpu'],concurrency:1,url:workerUrl,tokenEnv:'WORKER_TOKEN'}] : [])];
  const files=[[path.join(directory,'.env'),Object.entries(env).map(([k,v])=>`${k}=${JSON.stringify(v)}`).join('\n')+'\n'],[path.join(directory,'nodes.json'),JSON.stringify(nodes,null,2)+'\n']];
  if (!overwrite) for (const [file] of files) { try { await fs.access(file); throw new Error(`Refusing to overwrite ${file}`); } catch(e) { if(e.code !== 'ENOENT') throw e; } }
  for (const [file,content] of files) await fs.writeFile(file,content,{mode:0o600,flag:overwrite?'w':'wx'});
}
async function main() {
  const clis=await detectClis();
  console.log(`Available CLIs: ${clis.map(c=>c.name).join(', ') || 'none'}`);
  if (process.argv.includes('--check')) return;
  if (process.argv.includes('--non-interactive')) throw new Error('Use --non-interactive with --check');
  const rl=readline.createInterface({input:process.stdin,output:process.stdout});
  try {
    const workspace=(await rl.question(`Workspace [${process.cwd()}]: `)).trim() || process.cwd();
    const cli=(await rl.question(`CLI command [${clis[0]?.name || 'none'}]: `)).trim() || clis[0]?.name;
    const apiKey=(await rl.question('Optional OpenAI API key: ')).trim();
    const workerUrl=(await rl.question('Optional cloud worker URL: ')).trim();
    const workerToken=workerUrl ? (await rl.question('Cloud worker token: ')).trim() : '';
    let exists=false; for(const file of ['.env','nodes.json']) try { await fs.access(file); exists=true; } catch(e) { if(e.code!=='ENOENT') throw e; }
    let overwrite=false; if(exists) { overwrite=/^y(es)?$/i.test((await rl.question('Existing config will be overwritten. Continue? [y/N]: ')).trim()); if(!overwrite) { console.log('No files changed.'); return; } }
    await writeConfig({workspace,cli,apiKey,workerUrl,workerToken,overwrite}); console.log('Saved .env and nodes.json.');
  } finally { rl.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e=>{console.error(e.message);process.exitCode=1;});
