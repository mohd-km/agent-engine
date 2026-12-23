import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const cliName = command => path.basename(command).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();

const names = ['claude', 'codex', 'gemini', 'agy', 'opencode'];
export async function findExecutable(command, env = process.env) {
  const extensions = process.platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  const dirs = command.includes('/') || command.includes('\\') ? [''] : (env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) for (const ext of extensions) {
    const candidate = dir ? path.join(dir, command + ext) : command + ext;
    try { await access(candidate, constants.X_OK); if ((await stat(candidate)).isFile()) return path.resolve(candidate); } catch {}
  }
  return null;
}
// npm installs Windows command shims. Use the fixed CLI arguments through cmd.exe;
// prompts remain on stdin for commands that support this path.
export function cliInvocation(executable, args, platform = process.platform) {
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(executable)) return [executable, args];
  if (/["%!?&|<>^\r\n]/.test(executable) || !args.every(arg => /^[\w@./:-]+$/.test(arg))) {
    throw new Error('Unsupported characters in Windows CLI shim invocation');
  }
  return ['cmd.exe', ['/d', '/v:off', '/s', '/c', `""${executable}" ${args.join(' ')}"`]];
}

export async function detectClis(env = process.env) {
  const choices = [...(env.CLI_CMD ? [env.CLI_CMD] : []), ...names];
  const found = [];
  for (const command of [...new Set(choices)]) {
    const executable = await findExecutable(command, env);
    if (executable) found.push({ name: command, executable });
  }
  return found;
}
export async function runCli(prompt, { workspace = process.cwd(), timeoutMs = 120000, env = process.env, command, maxOutputBytes = 4 * 1024 * 1024 } = {}) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('A prompt is required');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 3600000) throw new Error('Invalid timeout');
  if (!(await stat(workspace)).isDirectory()) throw new Error('Workspace must be a directory');
  const cli = command ? { name: command, executable: await findExecutable(command, env) } : (await detectClis(env))[0];
  if (!cli?.executable) throw new Error('No coding CLI found on PATH');
  const name = cliName(cli.name);
  const args = name === 'opencode' ? ['run', '--dir', path.resolve(workspace)] : name === 'codex' ? ['exec', '-'] : ['claude', 'gemini', 'agy'].includes(name) ? ['-p', prompt] : [];
  const [binary, invocationArgs] = cliInvocation(cli.executable, args);
  return await new Promise((resolve, reject) => {
    const child = spawn(binary, invocationArgs, { cwd: workspace, env, shell: false, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsVerbatimArguments: binary === 'cmd.exe' });
    let stdout = '', stderr = '', bytes = 0, reason;
    const stop = message => { if (reason) return; reason = message; try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { child.kill('SIGKILL'); } };
    const timer = setTimeout(() => stop('CLI timed out'), timeoutMs);
    const collect = (chunk, stream) => { bytes += chunk.length; if (bytes > maxOutputBytes) return stop('CLI output limit exceeded'); if (stream === 'out') stdout += chunk; else stderr += chunk; };
    child.stdout.on('data', chunk => collect(chunk, 'out')); child.stderr.on('data', chunk => collect(chunk, 'err'));
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (reason || code !== 0) {
        const error = new Error(reason || `CLI failed (${code ?? signal}): ${stderr}`);
        Object.assign(error, { stdout, stderr, code, signal });
        if (!reason && /\b(?:http(?: status)?[ :]+429|too many requests|rate limit(?:ed| exceeded)?|quota exceeded|usage limit reached|resource_exhausted)\b/i.test(stderr)) {
          error.status = 429;
          const retryAfter = /^Retry-After:\s*(\d+)\s*$/im.exec(stderr);
          if (retryAfter) error.retryAfterMs = Number(retryAfter[1]) * 1000;
        } else if (!reason && /\bhttp(?: status)?[ :]+(?:503|529)\b/i.test(stderr)) {
          error.status = 503;
        } else if (!reason && /\b(?:http(?: status)?[ :]+401|sign[ -]?in required|not logged in|please (?:sign|log) in)\b/i.test(stderr)) {
          error.status = 401;
        }
        reject(error);
      } else {
        resolve({ cli: cli.name, stdout, stderr, code });
      }
    });
    child.stdin.on('error', () => {}); child.stdin.end(args.length && args.at(-1) === prompt ? undefined : prompt);
  });
}
