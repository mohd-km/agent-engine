import { attachmentExcerpts, resolveContext } from './routing-context.js';

const ENGINE_ALIASES = new Map([
  ['claude', 'claude'], ['claude code', 'claude'], ['claude-code', 'claude'],
  ['opencode', 'opencode'], ['codex', 'codex'], ['co-dex', 'codex'], ['co dex', 'codex'], ['code x', 'codex'],
  ['gemini', 'gemini'],
  ['antigravity', 'agy'], ['anti-gravity', 'agy'], ['anti gravity', 'agy'], ['agy', 'agy'],
  ['inference', 'inference'],
  ['auto', 'auto'], ['automatic', 'auto'],
  ['manual', 'default-order'], ['default', 'default-order'], ['default-order', 'default-order'],
]);
const ENGINE_TOKEN = [...ENGINE_ALIASES.keys()].sort((a, b) => b.length - a.length)
  .map(alias => alias.replaceAll(' ', '\\s+')).join('|');
const MODE_TOKEN = 'auto|fast|think';
const NODE_TOKEN = '[a-z0-9][a-z0-9._-]*(?<![._-])';

const LOOKUP = /^(?:please\s+)?(?:what (?:is|are|time|does)\b|when (?:is|does|do)\b|where (?:is|are)\b|who is\b|how (?:many|much|long)\b|(?:look up|show|list|format|convert|translate|spell|repeat|lowercase|uppercase)\b)/i;
const SUBSTANTIVE = /\b(?:analy[sz]\w*|assess|compare|debug|diagnose|evaluate|implement|investigate|recommend\w*|refactor|trade-?offs?|risks?|implications|should (?:i|we)|strategy|plan\b|cover letter|résumé|resume|cv|essay|proposal|pitch|outreach|architect\w*|audit|critique|advise|advice|decision|pros and cons)\b/i;
const COMPLEX = /\b(?:pay(?:ment)?|refund|invoice|bank|card|loan|tax|invest\w*|stock|insurance|passport|visa|password|sign[ -]?in|log[ -]?in|account|identity|buy|order|book(?:ing)?|reserve|checkout|subscribe|cancel my|reply to|email (?:to|him|her|them)|message (?:to|him|her|them)|plan (?:for|my|the)|research|apply|fill (?:in|out)|form|submit|step by step|across sites|each site|build|design|complex|reason|prove)\b/i;
const PC_BROWSER = /\b(?:own-chrome|my chrome|everyday chrome|laptop browser|local browser)\b/i;
const PC_LOCAL = /\b(?:on (?:my |the )?(?:pc|laptop)|windows (?:settings?|app)|desktop app|local excel|[a-z]:\\|local file on pc|pc-only|laptop-only)\b/i;
const PC_IP = /\b(?:use|needs?|requires?|from|through|via|on|with)\s+(?:(?:the|my|your)\s+)?(?:home|residential|pc|laptop)\s+ip\b/i;

const ENGINE_LABEL = 'engine|agent|provider';
const NODE_LABEL = 'node|computing node|machine';
const MODE_LABEL = 'mode|tier|effort';

function requestText(text) {
  return String(text ?? '').replace(/^[ \t]*(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*\r?$|(?![\s\S]))/gm, ' ')
    .replace(/^[ \t]*>[^\n]*/gm, ' ')
    .replace(/^[ \t]*(?:[- ]*(?:begin )?forwarded (?:message|email)[- ]*:?|[- ]*original message[- ]*|forwarded from[^\n]*)(?:\r?$)[\s\S]*/im, ' ')
    .trim();
}

function directiveText(text) {
  return requestText(text)
    .replace(/"[^"\n]*"|“[^”\n]*”|(?<!\w)'[^'\n]*'(?!\w)|‘[^’\n]*’|\x60[^\x60\n]*\x60/g, ' ')
    .replace(/\b(?:do not|don['’]t|never|avoid)\b[^.!?;,\n]*/gi, ' ').trim();
}

function toggle(text, label, values) {
  const pattern = new RegExp(
    '(?:^|[.!?;\\n]\\s*)(?:please\\s+)?(?:(?:' + label + ')\\s*:\\s*|' +
    '(?:switch|set|change)\\s+(?:the\\s+)?(?:' + label + ')\\s+to\\s+)(' + values + ')(?![\\w-])',
    'i',
  );
  return text.match(pattern)?.[1]?.toLowerCase().replace(/\s+/g, ' ');
}

/** Resolve supported CLI names and default-order routing. */
export function engineDirective(text, requested = 'auto') {
  const dir = directiveText(text);
  const cue = new RegExp(
    '(?:^|[.!?;\\n,]\\s*)(?:please\\s+)?use\\s+(?:the\\s+)?(' + ENGINE_TOKEN + ')(?![\\w-]|\\s+mode\\b)' +
    '|\\b(?:do|run|execute|handle|complete)\\s+(?:this|it|the task)\\s+(?:on|in|with|using|via)\\s+(' + ENGINE_TOKEN + ')(?![\\w-])' +
    '|\\b(?:send|route|assign|hand)\\s+(?:(?:this|it|the task)\\s+)?to\\s+(' + ENGINE_TOKEN + ')(?![\\w-])' +
    '|\\b(?:ask|have|let)\\s+(' + ENGINE_TOKEN + ')\\s+(?:to|handle|check|review|fix|run|do|build|write)\\b' +
    '|\\busing\\s+(' + ENGINE_TOKEN + ')\\s*(?=[.!?;\\n]|$)',
    'i',
  );
  const match = cue.exec(dir);
  const explicit = toggle(dir, ENGINE_LABEL, ENGINE_TOKEN) ||
    /(?:^|[.!?;\n]\s*)(?:please\s+)?use\s+(auto(?:matic)?|default|manual)\s+routing\b/i.exec(dir)?.[1] ||
    match?.slice(1).find(Boolean);
  const engine = ENGINE_ALIASES.get(String(explicit ?? requested).trim().toLowerCase().replace(/\s+/g, ' '));
  if (!engine) throw new Error('Unsupported engine: ' + requested);
  return { engine, named: !['auto', 'default-order'].includes(engine), engineOverride: Boolean(explicit) };
}

function normalizeNode(value) {
  const node = String(value).trim().toLowerCase();
  return node === 'laptop' || node === 'local' ? 'pc' : node;
}

/** Resolve an explicit host directive, including configured IDs in natural language. */
export function nodeDirective(text, nodeIds = []) {
  const dir = directiveText(text);
  const explicit = toggle(dir, NODE_LABEL, NODE_TOKEN);
  if (explicit) return normalizeNode(explicit);
  const pattern = new RegExp(
    '\\b(?:do|run|execute|handle|send|queue|route)\\s+(?:(?:this|it|the task)\\s+)?(?:on|to)\\s+(?:(?:the|my)\\s+)?(' + NODE_TOKEN + ')' +
    '|\\buse\\s+(?:(?:the|my)\\s+)?(' + NODE_TOKEN + ')\\s+(?:node|machine)\\b', 'gi',
  );
  const known = new Set(['pc', 'cloud', ...nodeIds.map(normalizeNode)]);
  for (const match of dir.matchAll(pattern)) {
    const node = normalizeNode(match[1] || match[2]);
    if (known.has(node)) return node;
  }
}

function withoutDirectives(text) {
  const leading = new RegExp(
    '^(?:(?:' + [ENGINE_LABEL, NODE_LABEL, MODE_LABEL].join('|') + ')\\s*:\\s*[^.!?;\\n]+[.!?;\\n]\\s*' +
    '|(?:' + MODE_TOKEN + ')\\s+mode\\s*:\\s*' +
    '|(?:please\\s+)?use\\s+(?:the\\s+)?(?:' + ENGINE_TOKEN + ')[.!?;\\n]\\s*)+', 'i',
  );
  return text.replace(leading, '');
}

/** Classify the request and supplied text excerpts without I/O. */
export function classifyTier(text, requested = 'auto', context = '') {
  const body = requestText(text);
  const dir = directiveText(body);
  const prefix = /(?:^|[.!?;\n]\s*)(?:please\s+)?(fast|think|auto)\s+mode\s*:/i.exec(dir);
  const inline = /\b(?:in|use|on|switch(?: to)?)\s+(fast|think|auto)\s+mode\b/i.exec(dir) ||
    /\b(?:(?:put|run|keep)\s+(?:this|it)\s+on|switch\s+to)\s+(fast|think)\b/i.exec(dir);
  const explicit = toggle(dir, MODE_LABEL, MODE_TOKEN) || (prefix || inline)?.[1]?.toLowerCase();
  if (explicit && explicit !== 'auto') return { tier: explicit, why: 'requested in the message' };
  if (!explicit && /(?:^|[.!?;\n]\s*)(?:please\s+)?think (?:(?:deeply|carefully|hard|thoroughly)\b|(?:on|about) this\b)/i.test(dir)) {
    return { tier: 'think', why: 'requested in the message' };
  }
  const tier = explicit || String(requested).trim().toLowerCase();
  if (tier === 'fast' || tier === 'think') return { tier, why: 'chosen by caller' };
  if (tier !== 'auto') throw new Error('Invalid routing mode');
  if (/\bthen\s+(?:check|verify|update|change|send|run|repeat|report|fix|create|test)\b/i.test(body)) {
    return { tier: 'think', why: 'multiple dependent steps' };
  }
  const task = withoutDirectives(body);
  const words = task.split(/\s+/).filter(Boolean).length;
  if (LOOKUP.test(task) && !SUBSTANTIVE.test(task) && words <= 35) {
    return { tier: 'fast', why: 'bounded lookup or transformation' };
  }
  const keyword = SUBSTANTIVE.exec(task) || COMPLEX.exec(task);
  if (keyword) return { tier: 'think', why: 'complexity: ' + keyword[0].toLowerCase() };
  const excerpts = Array.isArray(context) ? context : [context];
  if (excerpts.slice(0, 12).some(excerpt => {
    if (typeof excerpt !== 'string') return false;
    const sample = excerpt.slice(0, 4500);
    return SUBSTANTIVE.test(sample) || COMPLEX.test(sample);
  })) {
    return { tier: 'think', why: 'complexity in the submitted material' };
  }
  const bullets = (task.match(/(?:^|\n)\s*(?:[-*•]|\d+[.)])\s+\S+/g) || []).length;
  const questions = (task.match(/\?/g) || []).length;
  if (bullets >= 3 || (questions >= 2 && words >= 45) || words >= 90) {
    return { tier: 'think', why: 'multi-part or long request' };
  }
  return { tier: 'fast', why: 'short/direct request' };
}

const CODE_HEAVY = /\b(code|refactor|debug|implement|build|tests?|unit tests?|migrat\w*|audit|script|backend|frontend|api|deploy|benchmark|repo|multi[- ]file|end[- ]to[- ]end|full[- ]?stack|fix|patch|rewrite|pipeline|investigat\w*|analy[sz]\w*)\b/i;
const VISUAL_UI = /\b(visual|ui mockup|wireframe|screenshot|design|css|layout|canvas|typography|icon|styling|responsive|dark mode|light mode)\b/i;
const LONG_DOC = /\b(long (?:doc|document|pdf|transcript|book)|read (?:the )?(?:entire|whole|full) (?:pdf|book|doc|document|transcript)|contract|agreement|literature review|summari[sz]e (?:the |this )?(?:pdf|book|transcript|document))\b/i;
const CAPABILITIES = ['code_heavy', 'visual_ui', 'long_doc'];

/** Pick the strength to prefer for Auto routing. Quoted and forwarded text is ignored. */
export function classifyCapability(text, requested = 'auto') {
  const chosen = String(requested ?? 'auto').trim().toLowerCase();
  if (CAPABILITIES.includes(chosen) || chosen === 'general') return { capability: chosen, capabilityWhy: 'chosen by caller' };
  if (chosen !== 'auto') throw new Error('Invalid capability');
  const task = withoutDirectives(requestText(text));
  const code = CODE_HEAVY.test(task);
  if (VISUAL_UI.test(task) && !code) return { capability: 'visual_ui', capabilityWhy: 'visual or layout work' };
  if (LONG_DOC.test(task) && !code) return { capability: 'long_doc', capabilityWhy: 'long document' };
  if (code) return { capability: 'code_heavy', capabilityWhy: 'code or analysis work' };
  return { capability: 'general', capabilityWhy: 'no specific strength needed' };
}

const HEAVY_CODE_ACTION = /\b(?:refactor|debug|implement|fix|patch|deploy|migrat\w*|unit tests?|run tests?|benchmark|rewrite|audit|pipeline|multi[- ]file|end[- ]to[- ]end)\b/i;

/** Separate lightweight text/lookup work from heavy code, browser, or Think workloads. */
export function classifyLane(text, { tier = 'auto', capability = 'auto', pcRequired = false } = {}) {
  const resolvedTier = tier === 'auto' ? classifyTier(text).tier : tier;
  const resolvedCap = capability === 'auto' ? classifyCapability(text).capability : capability;
  const task = withoutDirectives(requestText(text));
  const browserOrPortal = pcRequired || /\b(?:browser|chrome|portal|scrape|screenshot|playwright)\b/i.test(task);
  const heavyCode = HEAVY_CODE_ACTION.test(task) || (resolvedCap === 'code_heavy' && !LOOKUP.test(task));
  if (resolvedTier === 'fast' && !browserOrPortal && !heavyCode) {
    return { lane: 'light', laneWhy: 'fast text or lookup task eligible for the higher light-lane load cap' };
  }
  return {
    lane: 'heavy',
    laneWhy: resolvedTier === 'think'
      ? 'think-tier reasoning uses the strict heavy-lane load cap'
      : browserOrPortal
        ? 'browser or local-PC workload uses the strict heavy-lane load cap'
        : 'code-heavy workload uses the strict heavy-lane load cap',
  };
}

/** Resolve tier, engine, and placement. The scheduler checks live capacity separately. */
export function classifyIntent(text, {
  tier = 'auto', engine = 'auto', node = 'auto', nodeIds = [], context = '', ownChrome = false, pcReason = '',
  attachments = [], attachmentRoot, capability = 'auto',
} = {}) {
  const requestedNode = nodeDirective(text, nodeIds) ?? normalizeNode(node);
  const dir = directiveText(text);
  let reason = String(pcReason ?? '').trim();
  if (!reason && (ownChrome || PC_BROWSER.test(dir))) reason = 'needs the PC browser or login';
  if (!reason && PC_IP.test(dir)) reason = 'needs the PC or home IP';
  if (!reason && PC_LOCAL.test(dir)) reason = 'needs local PC access';
  if (!reason && requestedNode === 'pc') reason = 'PC explicitly requested';
  const pcRequired = Boolean(reason);
  if (pcRequired && requestedNode === 'cloud') throw new Error('PC-required task cannot run on cloud');
  const excerpts = [
    ...attachmentExcerpts(attachments, attachmentRoot),
    ...(Array.isArray(context) ? context : [context]).slice(0, 12),
  ];
  const tierResult = classifyTier(text, tier, excerpts);
  const capResult = classifyCapability(text, capability);
  const laneResult = classifyLane(text, { tier: tierResult.tier, capability: capResult.capability, pcRequired });
  return {
    ...tierResult,
    ...engineDirective(text, engine),
    ...capResult,
    ...laneResult,
    requestedNode,
    node: requestedNode === 'auto' ? (pcRequired ? 'pc' : 'cloud') : requestedNode,
    pcRequired,
    reason: reason || (requestedNode === 'auto' ? 'cloud preferred for portable work' : 'node explicitly requested'),
  };
}

/** Optionally link to a context service after completing local classification. */
export async function resolveIntent(text, options = {}) {
  const intent = classifyIntent(text, options);
  return { ...intent, ...await resolveContext(directiveText(text), options) };
}
