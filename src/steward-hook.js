import fs from 'node:fs';
import path from 'node:path';

/**
 * Built-in fail-closed destructive shell patterns blocked in PreToolUse hooks.
 */
export const DESTRUCTIVE_SHELL_PATTERNS = [
  /\brm\s+-[rf]{1,2}\s+[\/\\]/i,
  /\brmdir\s+\/s\s+\/q\s+[c-z]:[\/\\]/i,
  /\bformat\s+[c-z]:/i,
  /\bgit\s+push\s+.*--force/i,
  /\bgit\s+push\s+.*-f\b/i,
  /\bgit\s+push\s+(?:origin\s+)?(?:main|master)\b/i,
  /\btype\s+.*\.env/i,
  /\bcat\s+.*\.env/i,
  /\bGet-Content\s+.*\.env/i,
  /\bpkill\s+-f\s+node\b/i,
  /(?:cat|type|Get-Content)\s+.*config[\/\\]auth[\/\\]/i,
];

function isAntigravityPayload(payload) {
  return Boolean(
    payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      payload.hookEventName === 'PreToolUse' &&
      (typeof payload.conversationId === 'string' || Array.isArray(payload.workspacePaths)),
  );
}

function denyResult(reason, { agy = false } = {}) {
  if (agy) {
    return { decision: 'deny', reason };
  }
  return {
    permission: 'deny',
    decision: 'deny',
    reason,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}

function allowResult({ agy = false } = {}) {
  if (agy) {
    return { decision: 'allow' };
  }
  return { permission: 'allow', decision: 'allow' };
}

/**
 * Compile dynamic veto_regex rules from a local JSONL scar ledger.
 */
export function loadScarVetoes(scarsPath) {
  const vetoes = [];
  if (!scarsPath || !fs.existsSync(scarsPath)) return vetoes;
  const lines = fs.readFileSync(scarsPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const raw = typeof row?.veto_regex === 'string' ? row.veto_regex.trim() : '';
    if (!raw) continue;
    try {
      vetoes.push({
        id: String(row.id || 'scar'),
        pattern: new RegExp(raw, 'i'),
        source: raw,
        rule: String(row.rule || ''),
      });
    } catch {
      // Skip invalid regexes so one bad scar never breaks the gate.
    }
  }
  return vetoes;
}

export function extractPreToolTargets(payload) {
  const candidates = [
    payload?.command,
    payload?.CommandLine,
    payload?.cmd,
    payload?.tool_input?.command,
    payload?.tool_input?.CommandLine,
    payload?.tool_input?.cmd,
    payload?.toolInput?.command,
    payload?.toolInput?.CommandLine,
    payload?.toolInput?.cmd,
    payload?.toolCall?.args?.CommandLine,
    payload?.toolCall?.args?.command,
    payload?.toolCall?.args?.cmd,
    payload?.file_path,
    payload?.path,
    payload?.tool_input?.file_path,
    payload?.tool_input?.path,
    payload?.toolCall?.args?.Path,
    payload?.toolCall?.args?.TargetFile,
  ];
  const targets = [];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim() && !targets.includes(value)) {
      targets.push(value);
    }
  }
  return targets;
}

/**
 * Fail-closed PreToolUse safety gate supporting Claude Code, Antigravity, and generic CLI payloads.
 */
export function checkPreTool(payload, opts = {}) {
  const agy = opts.agy === true || isAntigravityPayload(payload);
  const resultOpts = { agy };
  try {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return denyResult('Blocked by steward hook (fail-closed): invalid PreToolUse payload', resultOpts);
    }
    const targets = extractPreToolTargets(payload);
    if (targets.length === 0) {
      return allowResult(resultOpts);
    }

    for (const target of targets) {
      for (const pattern of DESTRUCTIVE_SHELL_PATTERNS) {
        if (pattern.test(target)) {
          return denyResult(`Blocked by steward hook: command matches protected destructive pattern (${pattern.source})`, resultOpts);
        }
      }
    }

    const defaultScars = opts.dataDir ? path.join(opts.dataDir, 'scars.jsonl') : undefined;
    const scarVetoes = Array.isArray(opts.scarVetoes)
      ? opts.scarVetoes
      : loadScarVetoes(opts.scarsPath || defaultScars);

    for (const target of targets) {
      for (const veto of scarVetoes) {
        if (veto.pattern.test(target)) {
          return denyResult(`Blocked by steward hook (${veto.id}): command matches scar veto pattern (${veto.source})`, resultOpts);
        }
      }
    }

    return allowResult(resultOpts);
  } catch (err) {
    return denyResult(`Blocked by steward hook (fail-closed): ${err?.message || 'unexpected hook error'}`, resultOpts);
  }
}
