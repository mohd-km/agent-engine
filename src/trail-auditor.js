import fs from 'node:fs/promises';

const DEFAULT_AGENT_ACTORS = new Set(['agent', 'claude', 'claude-code', 'codex', 'gemini', 'antigravity', 'agy']);
const LOAD_HOLD_PATTERN = /held in the queue:\s*high server load|capacity[_ ]rejected|load[_ ]hold/i;

function normalizeSignature(project, outcome) {
  const words = String(outcome || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 3)
    .slice(0, 4)
    .join(' ');
  return words ? `${project} :: ${words}` : '';
}

async function loadEvents(input) {
  const items = Array.isArray(input) ? input : [input];
  const rows = [];
  for (const item of items) {
    if (typeof item === 'string') {
      let text;
      try {
        text = await fs.readFile(item, 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          rows.push(JSON.parse(line));
        } catch {
          // Ignore malformed log lines
        }
      }
    } else if (item && typeof item === 'object') {
      rows.push(item);
    }
  }
  return rows;
}

/**
 * Audit the trailing N days (default 7) of JSONL execution-trail events with 0 LLM tokens.
 * Surfaces repeated agent loops and queue load-holds so routine work can be promoted to scripts or local models.
 */
export async function auditExecutionTrail(input, {
  days = 7,
  now = Date.now(),
  minRepeats = 2,
  promoteThreshold = 3,
  agentActors = DEFAULT_AGENT_ACTORS,
  maxPatterns = 10,
  maxProjects = 8,
} = {}) {
  const actorSet = agentActors instanceof Set
    ? agentActors
    : new Set(agentActors.map((a) => String(a).toLowerCase()));
  const cutoff = now - days * 86_400_000;
  const rows = await loadEvents(input);

  const byProject = new Map();
  const bySignature = new Map();
  let totalEvents = 0;
  let queueLoadHolds = 0;

  for (const row of rows) {
    const ts = row.timestamp ? Date.parse(row.timestamp) : NaN;
    if (Number.isFinite(ts) && ts < cutoff) continue;
    totalEvents++;

    const actor = String(row.actor || 'unknown').toLowerCase();
    const project = String(row.project || 'general').toLowerCase();
    const outcome = String(row.outcome || '').trim();

    if (LOAD_HOLD_PATTERN.test(outcome)) {
      queueLoadHolds++;
      continue;
    }

    if (actorSet.has(actor)) {
      byProject.set(project, (byProject.get(project) || 0) + 1);
      const signature = normalizeSignature(project, outcome);
      if (signature) {
        bySignature.set(signature, (bySignature.get(signature) || 0) + 1);
      }
    }
  }

  const repeatedPatterns = [...bySignature.entries()]
    .filter(([, count]) => count >= minRepeats)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxPatterns)
    .map(([pattern, count]) => ({
      pattern,
      count,
      promote: count >= promoteThreshold,
      recommendation: count >= promoteThreshold
        ? 'Promote to Tier-0 script (0 tokens) or Tier-1 local model'
        : `Watch for ${promoteThreshold}rd repeat`,
    }));

  const topAgentProjects = [...byProject.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxProjects)
    .map(([project, agentRuns]) => ({ project, agentRuns }));

  return {
    days,
    totalEvents,
    queueLoadHolds,
    topAgentProjects,
    repeatedPatterns,
  };
}

export function formatTrailAudit(report) {
  const lines = [
    `Execution trail audit (${report.days}d): ${report.totalEvents} events, ${report.queueLoadHolds} load-holds`,
  ];
  if (report.repeatedPatterns.length) {
    lines.push('Repeated agent loops:');
    for (const item of report.repeatedPatterns) {
      lines.push(`- ${item.pattern} (${item.count}x in ${report.days}d) -> ${item.recommendation}`);
    }
  } else {
    lines.push('No repeated agent loops detected.');
  }
  if (report.queueLoadHolds > 0) {
    lines.push(`- Queue load-holds: ${report.queueLoadHolds} in ${report.days}d (offload routine lookups/text to Tier-0 or local open-weight model)`);
  }
  return lines.join('\n');
}
