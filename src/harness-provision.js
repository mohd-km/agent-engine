import { ownerLocked } from './account-policy.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import defaults from '../blueprints.example.json' with { type: 'json' };
import { cliInvocation, findExecutable } from './cli-runner.js';

const exec = promisify(execFile);
const gib = 1024 ** 3;
const installers = new Map([
  ['codex', ['npm', ['install', '--global', '@openai/codex']]],
]);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
const isCapacity = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER / gib;

export function validateBlueprints(input) {
  if (!isRecord(input) || !Object.keys(input).length) throw new Error('Expected a non-empty CLI blueprint object');
  const entries = Object.entries(input).map(([id, blueprint]) => {
    const invalid = () => new Error(`Invalid CLI blueprint: ${id}`);
    if (!/^[a-z][a-z0-9-]*$/.test(id) || !isRecord(blueprint) || !isText(blueprint.binary) ||
        !isText(blueprint.skillsTarget) || !isRecord(blueprint.healthProbe)) throw invalid();
    const { cmd, args, okPattern } = blueprint.healthProbe;
    if (!isText(cmd) || !Array.isArray(args) ||
        !args.every(value => typeof value === 'string' && !value.includes('\0')) || !isText(okPattern)) throw invalid();
    try { new RegExp(okPattern, 'im'); } catch { throw invalid(); }
    const { minPcRamGb = 3, minCloudRamGb = 4, minDiskGb = 10 } = blueprint;
    if (![minPcRamGb, minCloudRamGb, minDiskGb].every(isCapacity)) throw invalid();
    return [id, { ...(ownerLocked(blueprint) && { owner_locked: true }), binary: blueprint.binary, healthProbe: { cmd, args: [...args], okPattern },
      skillsTarget: blueprint.skillsTarget, minPcRamGb, minCloudRamGb, minDiskGb }];
  });
  return Object.assign(Object.create(null), Object.fromEntries(entries));
}

export async function loadBlueprints(file = process.env.AGENT_BLUEPRINTS) {
  return validateBlueprints(file ? JSON.parse(await fs.readFile(file, 'utf8')) : defaults);
}

export async function workspaceFreeDiskBytes(workspace) {
  try {
    const { bavail, bsize } = await fs.statfs(workspace);
    const bytes = bavail * bsize;
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
  } catch {
    return null;
  }
}

export function checkNodeEligibility(node, blueprint, health = node) {
  if (ownerLocked(blueprint)) return { eligible: false, reasons: ['owner_locked'] };
  const ramGb = node.kind === 'cloud' ? blueprint.minCloudRamGb : blueprint.minPcRamGb;
  const checks = [
    ['RAM', health?.freeBytes, ramGb * gib],
    ['disk', health?.freeDiskBytes, blueprint.minDiskGb * gib],
  ];
  const reasons = [];
  if (node.online === false || health?.healthy === false) reasons.push('Node is offline');
  for (const [label, available, minimum] of checks) {
    if (!Number.isFinite(available) || available < 0) reasons.push(`Live free ${label} is unavailable`);
    else if (available < minimum) reasons.push(`Needs ${minimum / gib} GiB free ${label}`);
  }
  return { eligible: reasons.length === 0, reasons };
}

export async function installTool(id, { run = exec, platform = process.platform } = {}) {
  const recipe = installers.get(id);
  if (!recipe) throw new Error(`No automatic installer for ${id}. Install it using the vendor instructions.`);
  const [cmd, args] = recipe;
  const [binary, invocationArgs] = cliInvocation(platform === 'win32' ? cmd + '.cmd' : cmd, args, platform);
  await run(binary, invocationArgs, { timeout: 180_000, windowsHide: true, windowsVerbatimArguments: binary === 'cmd.exe' });
}

export async function probeAccount(blueprint, { run = exec, cwd, find = findExecutable, platform = process.platform } = {}) {
  if (ownerLocked(blueprint)) return false;
  const { cmd, args, okPattern } = blueprint.healthProbe;
  const signedIn = output => new RegExp(okPattern, 'im').test(output) &&
    !/\b(?:not (?:logged|signed) in|login required|unauthorized|invalid_grant|token expired)\b/i.test(output);
  try {
    const executable = platform === 'win32' ? await find(cmd) ?? cmd : cmd;
    const [binary, invocationArgs] = cliInvocation(executable, args, platform);
    const { stdout = '', stderr = '' } = await run(binary, invocationArgs, {
      cwd, timeout: 10_000, windowsHide: true, windowsVerbatimArguments: binary === 'cmd.exe',
    });
    return signedIn(`${stdout}\n${stderr}`);
  } catch (error) {
    if (Number.isInteger(error.code) && !error.killed) return false;
    throw error;
  }
}

export async function ensureSkills(directories, target, { home = os.homedir(), cwd = process.cwd() } = {}) {
  const destination = target.startsWith('~/') ? path.resolve(home, target.slice(2)) : path.resolve(cwd, target);
  const sources = await Promise.all(directories.map(async directory => {
    const source = await fs.realpath(path.resolve(cwd, directory));
    if (!(await fs.stat(path.join(source, 'SKILL.md'))).isFile()) throw new Error(`Missing SKILL.md in ${directory}`);
    return source;
  }));
  if (sources.length) await fs.mkdir(destination, { recursive: true });
  const result = { linked: [], existing: [] };
  for (const source of sources) {
    const name = path.basename(source);
    try {
      await fs.symlink(source, path.join(destination, name), process.platform === 'win32' ? 'junction' : 'dir');
      result.linked.push(name);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      result.existing.push(name);
    }
  }
  return result;
}

export async function wireLocal(id, blueprint, {
  node, syncDevice, apply = false, skills = [], kind = 'local', workspace = process.cwd(),
  health, find = findExecutable, install = installTool, probe = probeAccount, link = ensureSkills,
} = {}) {
  try {
    if (ownerLocked(blueprint)) return { status: 'blocked', reason: 'owner_locked' };
    if (node?.role === 'desktop') {
      if (!node.online || !apply) return { status: node.online ? 'planned' : 'deferred' };
      await syncDevice(node.id, id);
      return { status: 'sync_triggered' };
    }
    const capacity = health ?? { freeBytes: os.freemem(), freeDiskBytes: await workspaceFreeDiskBytes(workspace) };
    const { eligible, reasons } = checkNodeEligibility({ kind }, blueprint, capacity);
    if (!eligible) return { status: 'deferred', reasons };
    if (!apply) return { status: 'planned', cli: id, skills };
    if (!await find(blueprint.binary)) {
      await install(id);
      if (!await find(blueprint.binary)) return { status: 'failed', reason: 'Installed CLI is not on PATH' };
    }
    if (!await probe(blueprint, { cwd: workspace })) {
      return { status: 'awaiting_sign_in', reason: `Run the vendor login for ${id} on this machine, then retry.` };
    }
    return { status: 'ready', skills: await link(skills, blueprint.skillsTarget, { cwd: workspace }) };
  } catch (error) {
    return { status: 'failed', reason: error.code ? `Provisioning failed (${error.code})` : error.message };
  }
}
