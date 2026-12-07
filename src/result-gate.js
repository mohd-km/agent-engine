import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const PROVENANCE_TAGS = Object.freeze({
  W: 'witnessed',
  O: 'owner-ruled',
  A: 'assumed',
});

const CLAIM_VERB_RX = /\b(?:done|fixed|verified|passed|passing|deployed|live|created|updated|removed|wired|sent|completed)\b/i;

export function tagProvenance(text, tag = 'W') {
  const code = String(tag || 'W').trim().toUpperCase();
  if (!PROVENANCE_TAGS[code]) {
    throw new Error(`Invalid provenance tag "${tag}"; expected W, O, or A`);
  }
  const value = String(text || '').trim();
  if (!value) return `[${code}]`;
  if (/^\[(?:W|O|A)\]\s*/.test(value)) return value;
  return `[${code}] ${value}`;
}

export function parseProvenance(text) {
  const value = String(text || '');
  const counts = { W: 0, O: 0, A: 0 };
  const items = [];
  const assumedClaims = [];
  const untaggedClaims = [];

  for (const rawLine of value.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const matches = [...line.matchAll(/\[(W|O|A)\]/g)];
    if (matches.length > 0) {
      for (const match of matches) {
        const code = match[1];
        counts[code] += 1;
        items.push({ tag: code, kind: PROVENANCE_TAGS[code], line });
      }
      const hasWitnessedOrOwner = matches.some((m) => m[1] === 'W' || m[1] === 'O');
      const hasAssumed = matches.some((m) => m[1] === 'A');
      if (hasAssumed && !hasWitnessedOrOwner && CLAIM_VERB_RX.test(line)) {
        assumedClaims.push(line);
      }
    } else if (CLAIM_VERB_RX.test(line)) {
      untaggedClaims.push(line);
    }
  }

  return {
    counts,
    totalTagged: counts.W + counts.O + counts.A,
    items,
    assumedClaims,
    untaggedClaims,
  };
}

export function checkProvenance(text, options = {}) {
  const strict = Boolean(options.strict);
  const allowAssumed = options.allowAssumed !== false;
  const parsed = parseProvenance(text);
  const issues = [];

  if (parsed.assumedClaims.length > 0) {
    issues.push(`Assumed [A] tag used on completion or verification claim (${parsed.assumedClaims.length})`);
  }
  if (!allowAssumed && parsed.counts.A > 0) {
    issues.push(`Assumed [A] tags disallowed (${parsed.counts.A} found)`);
  }
  if (strict) {
    if (parsed.untaggedClaims.length > 0) {
      issues.push(`Untagged completion or verification claims (${parsed.untaggedClaims.length})`);
    }
    if (parsed.totalTagged === 0 && String(text || '').trim().length > 0) {
      issues.push('No [W], [O], or [A] provenance tags found');
    }
  }

  return {
    ok: issues.length === 0,
    strict,
    ...parsed,
    issues,
  };
}

/**
 * Verify that claimed file paths exist, are non-empty, and pass JS syntax check where applicable.
 */
export function verifyFiles(relOrAbsPaths, { root = process.cwd() } = {}) {
  const missing = [];
  const empty = [];
  const syntaxFailed = [];
  const checked = [];

  for (const raw of relOrAbsPaths || []) {
    const filePath = String(raw || '').trim();
    if (!filePath) continue;
    const abs = path.isAbsolute(filePath) ? filePath : path.resolve(root, filePath);
    if (!fs.existsSync(abs)) {
      missing.push(filePath);
      continue;
    }
    const stat = fs.statSync(abs);
    if (stat.isFile() && stat.size === 0) {
      empty.push(filePath);
      continue;
    }
    if (/\.(?:cjs|mjs|js)$/.test(abs)) {
      try {
        execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe', timeout: 5000 });
      } catch (err) {
        syntaxFailed.push(`${filePath}: ${(err.stderr || err.message).toString().trim()}`);
        continue;
      }
    }
    checked.push(filePath);
  }

  const ok = missing.length === 0 && empty.length === 0 && syntaxFailed.length === 0;
  return { ok, checked, missing, empty, syntaxFailed };
}

/**
 * Check a reply for claimed local file paths and provenance integrity.
 */
export function checkReplyClaims(text, options = {}) {
  const value = String(text || '');
  const found = new Set();
  const rx = /\b((?:src|scripts|test|docs|config|lib)\/[A-Za-z0-9_.\-\/]+\.(?:md|cjs|mjs|js|ts|py|json))\b/g;
  let match;
  while ((match = rx.exec(value)) !== null) {
    found.add(match[1]);
  }
  const fileRes = verifyFiles([...found], { root: options.root || process.cwd() });
  const provenance = checkProvenance(value, {
    strict: Boolean(options.strictProvenance),
    allowAssumed: options.allowAssumed !== false,
  });
  const ok = options.strictProvenance
    ? (fileRes.ok && provenance.ok)
    : (fileRes.ok && provenance.assumedClaims.length === 0);
  return { ...fileRes, ok, provenance };
}
