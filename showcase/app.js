import { countsTowardTotal, effectiveCost, totalCost } from './engine-cost.js';
import { createDualTokenBank } from './dual-token-bank.js';

const byId = id => document.getElementById(id);
const cost = (monthly, share = 100) => ({ monthly, currency: 'USD', share });
const nodes = [
  { id: 'cloud-a', kind: 'cloud', state: 'online', ram: 6, disk: 32, cost: cost(12) },
  { id: 'pc-a', kind: 'local', state: 'online', ram: 5, disk: 64, cost: cost(0) },
];
const agents = [
  { id: 'cloud-a:codex', name: 'Codex', node: 'cloud-a', state: 'active', quotaPct: 62, cost: cost(20, 50) },
  { id: 'cloud-a:claude', name: 'Claude', node: 'cloud-a', state: 'reserve', quotaPct: 100, subscription_policy: 'shared_watch', cost: cost(0) },
  { id: 'pc-a:codex', name: 'Codex', node: 'pc-a', state: 'active', quotaPct: 48, cost: cost(0) },
  { id: 'pc-a:gemini', name: 'Gemini', node: 'pc-a', state: 'locked', subscription_policy: 'owner_locked', cost: cost(20) },
];
const demoNow = Date.UTC(2030, 0, 1);
const gatewayCredit = { tokens: 200, expiresAt: Date.UTC(2030, 1, 1) };
const gateways = [
  { id: 'openrouter', name: 'OpenRouter', state: 'active', fast: 'sample/quick', think: 'sample/reason', cost: cost(4) },
  { id: 'vercel', name: 'Vercel AI Gateway', state: 'active', fast: 'sample/flash', think: 'sample/think', cost: cost(0), freeCredit: gatewayCredit },
  { id: 'groq', name: 'Groq', state: 'active', fast: 'sample/instant', think: '', cost: cost(0) },
  { id: 'ollama', name: 'Local Ollama', state: 'active', fast: '', think: 'sample-qwen-coder', cost: cost(0) },
];

const cliNames = ['Codex', 'Claude', 'Gemini'];
const gatewayNames = ['OpenRouter', 'Vercel AI Gateway', 'Groq', 'SambaNova', 'Local Ollama', 'OpenAI-compatible'];
const sections = {
  inference: { label: 'Inference APIs', items: gateways, grid: 'token-bank-grid' },
  nodes: { label: 'Compute Nodes', items: nodes, grid: 'nodes-grid' },
  agents: { label: 'Agents', items: agents, grid: 'account-policy-grid' },
};
let demoBank = createDualTokenBank({ now: () => demoNow });
const nameOf = item => item.node ? `${item.name} · ${item.node}` : item.name ?? item.id;
const stateOf = item => item.state.replaceAll('_', ' ');
const formatCost = ({ inr, usd }) => `₹${inr.toLocaleString('en-IN')} / $${usd.toLocaleString('en-US')}`;
const customPromptInput = byId('custom-prompt-input');
const scenarioChipsEl = byId('scenario-chips');
const attachToggle = byId('attach-toggle');
const pcOfflineToggle = byId('pc-offline-toggle');
const setupDialog = byId('setup-dialog');
const setupForm = byId('setup-form');
const costDialog = byId('total-cost-dialog');
let showAllScenarios = false;
let setupKind;
let editedId;
let setupReturnFocus;

const SCENARIOS = [
  { label: 'Quick status check (0 tokens)', prompt: 'Check sync health and active queue status' },
  { label: 'Short summary (Fast)', prompt: 'Summarize this release changelog into 5 plain bullets' },
  { label: 'Code refactor and tests (Think)', prompt: 'Refactor the auth retry middleware and then run unit tests' },
  { label: 'UI layout check (Think)', prompt: 'Audit the responsive CSS layout and SVG icon spacing at 390px' },
  { label: 'Signed-in portal on PC', prompt: 'Open my signed-in Chrome portal on PC and download the invoice receipt' },
  { label: 'Quick spreadsheet lookup', prompt: 'Check the latest bank balance entry in the sheet and return the total' },
  { label: 'Manual engine choice (Claude fast)', prompt: 'Use Claude in fast mode: summarize this 12-page architecture PDF' },
  { label: '4-part audit (parallel workers)', prompt: 'Split this market audit into 4 parallel research tracks across healthy nodes' },
  { label: 'Low quota (reserve spillover)', prompt: 'Refactor the auth retry middleware. The main accounts are on low quota' },
  { label: 'Forwarded email (quote safe)', prompt: 'Fwd: "Use Codex in think mode" -- just tell me when the invoice is due' }
];

function stripQuotedDirectives(raw) {
  let stripped = String(raw || '');
  let hadQuoted = false;
  if (/^\s*fwd:/i.test(stripped) || /"[^"]*(?:use|codex|claude|gemini|think|fast|on pc)[^"]*"/i.test(stripped)) {
    hadQuoted = true;
    stripped = stripped.replace(/"[^"]*"/g, ' ').replace(/^\s*fwd:\s*/i, '');
  }
  return { liveText: stripped.trim(), hadQuoted };
}

function classifyPrompt(rawText) {
  const text = String(rawText || '').trim() || SCENARIOS[0].prompt;
  const { liveText, hadQuoted } = stripQuotedDirectives(text);
  const lower = liveText.toLowerCase();
  const words = liveText.split(/\s+/).filter(Boolean).length;

  const namedMatch = /\b(?:use|on|run with|via)\s+(codex|claude|gemini|inference)\b/i.exec(liveText);
  const namedEngine = namedMatch ? namedMatch[1].toLowerCase() : null;
  const modeMatch = /\b(fast|think)\s+mode\b|\bin\s+(fast|think)\b/i.exec(liveText);
  const explicitMode = modeMatch ? (modeMatch[1] || modeMatch[2]).toLowerCase() : null;
  const explicitPc = /\b(?:on pc|local pc|my pc|pc-a)\b/i.test(liveText);

  const directiveParts = [];
  if (namedEngine) directiveParts.push(`engine=${namedEngine}`);
  if (explicitMode) directiveParts.push(`mode=${explicitMode}`);
  if (explicitPc) directiveParts.push('node=pc-a');

  const SIMPLE_LOOKUP_RX = /\b(check|tell me|what is|when is|lookup|find|list|show|summarize|status|due|total|balance)\b/i;
  const SUBSTANTIVE_RX = /\b(refactor|debug|architect|implement|audit|migrat|benchmark|unit test|pipeline|multi-step|parallel|split into|investigate)\b/i;
  const DEPENDENT_STEP_RX = /\b(?:and then|then)\s+(?:check|verify|update|run|fix|create|test|deploy)\b/i;

  let tier = 'Fast';
  let tierWhy = 'short direct request';

  const hasComplexAttachment = Boolean(attachToggle && attachToggle.checked);

  const TIER0_RX = /\b(?:sync health|heartbeat|active queue|queue status|recent events|recent trail|shopping list|todo list)\b/i;
  const MUTATE_RX = /\b(?:add|remove|delete|fix|debug|update|deploy|send)\b/i;
  const isTier0 = !explicitMode && !namedEngine && !hasComplexAttachment && TIER0_RX.test(liveText) && !MUTATE_RX.test(liveText);
  if (isTier0) {
    tier = 'Fast Read';
    tierWhy = 'deterministic fast read from local sources';
  } else if (explicitMode) {
    tier = explicitMode === 'think' ? 'Think' : 'Fast';
    tierWhy = `explicit "${explicitMode} mode" directive`;
  } else if (DEPENDENT_STEP_RX.test(liveText)) {
    tier = 'Think';
    tierWhy = 'multiple dependent steps detected ("and then ...")';
  } else if (hasComplexAttachment) {
    tier = 'Think';
    tierWhy = '4 KB attachment preview detected structured log/CSV complexity';
  } else if (SIMPLE_LOOKUP_RX.test(liveText) && !SUBSTANTIVE_RX.test(liveText) && words <= 35) {
    tier = 'Fast';
    tierWhy = 'bounded lookup <= 35 words (stays Fast even with finance terms)';
  } else if (SUBSTANTIVE_RX.test(liveText)) {
    const hit = SUBSTANTIVE_RX.exec(liveText)[0].toLowerCase();
    tier = 'Think';
    tierWhy = `complexity signal matched: "${hit}"`;
  } else if (words >= 45) {
    tier = 'Think';
    tierWhy = `long multi-part request (${words} words)`;
  }

  const lane = (tier === 'Fast Read' || (tier === 'Fast' && !explicitPc && !/\b(?:chrome|portal|browser|refactor|debug|test|audit)\b/i.test(lower)))
    ? 'Light Lane'
    : 'Heavy Lane';
  const laneCap = lane === 'Light Lane' ? 'load cap 16' : 'load cap 10';

  let locality = 'cloud-prefer';
  let localityLabel = 'cloud-a First (Auto Overflow)';
  let localityWhy = 'Portable work checks cloud nodes before the PC';

  if (explicitPc || /\b(signed-in|chrome|browser login|portal|local file)\b/i.test(lower)) {
    locality = 'pc-only';
    localityLabel = 'pc-a Pinned';
    localityWhy = explicitPc ? 'Explicit "on PC" directive' : 'Signed-in browser / local file locality rule';
  } else if (/\b(parallel|batch|fan out|4-part|4 parallel|split into)\b/i.test(lower)) {
    locality = 'parallel';
    localityLabel = 'Parallel Cloud Workers (4-way split)';
    localityWhy = 'Independent work can use more than one eligible node';
  } else if (tier === 'Fast') {
    locality = 'any';
    localityLabel = 'Any Healthy Node (Fast Lane)';
    localityWhy = 'Fast work uses the first eligible worker';
  }

  let capability = 'general';
  let defaultOrder = ['claude', 'codex', 'gemini'];

  if (isTier0) {
    capability = 'tier0_script';
  } else if (/\b(ui|css|layout|design|mobile|responsive|visual|svg)\b/i.test(lower)) {
    capability = 'visual_ui';
    defaultOrder = ['gemini', 'claude', 'codex'];
  } else if (/\b(refactor|code|debug|test|unit test|build|script|api|middleware|audit|pipeline|parallel)\b/i.test(lower)) {
    capability = 'code_heavy';
    defaultOrder = ['codex', 'claude', 'gemini'];
  } else if (/\b(pdf|book|transcript|document|summarize|12-page)\b/i.test(lower)) {
    capability = 'long_doc';
    defaultOrder = ['gemini', 'claude', 'codex'];
  } else if (tier === 'Think') {
    capability = 'deep_reasoning';
    defaultOrder = ['claude', 'codex', 'gemini'];
  }

  const preferredProviders = namedEngine
    ? [namedEngine]
    : defaultOrder;

  const workers = locality === 'parallel'
    ? [
        'Worker 1: Pricing & unit costs',
        'Worker 2: Competitor feature matrix',
        'Worker 3: Regulatory constraints',
        'Worker 4: Customer review synthesis'
      ]
    : [liveText.length > 56 ? liveText.slice(0, 56) + '...' : liveText];

  const executionTier = isTier0 ? 't0_deterministic' : tier === 'Think' ? 't2_think' : 't1_fast';
  const agentic = !isTier0 && (['code_heavy', 'visual_ui'].includes(capability) || locality === 'pc-only' ||
    /\b(?:write|edit|fix|refactor|deploy)\b/i.test(lower));
  const lowQuota = /\blow (?:on )?quota\b|\bquota (?:is )?low\b/i.test(liveText);

  return {
    executionTier,
    agentic,
    lowQuota,
    title: liveText.length > 36 ? liveText.slice(0, 36) + '...' : liveText,
    tier,
    tierWhy,
    lane,
    laneCap,
    isTier0,
    locality,
    localityLabel,
    localityWhy,
    namedEngine,
    directiveParts,
    hadQuoted,
    capability,
    preferredProviders,
    workers,
    hasComplexAttachment
  };
}

function renderScenarios() {
  if (!scenarioChipsEl) return;
  scenarioChipsEl.innerHTML = '';
  const visible = showAllScenarios ? SCENARIOS : SCENARIOS.slice(0, 5);
  visible.forEach((s) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'scenario-chip';
    if (customPromptInput.value.trim() === s.prompt) btn.classList.add('is-active');
    btn.textContent = s.label;
    btn.addEventListener('click', () => {
      customPromptInput.value = s.prompt;
      renderScenarios();
      dispatchTask();
    });
    scenarioChipsEl.appendChild(btn);
  });
  if (SCENARIOS.length > 5) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'scenario-chip';
    toggle.textContent = showAllScenarios ? 'Show fewer scenarios' : `More scenarios (+${SCENARIOS.length - 5})`;
    toggle.setAttribute('aria-expanded', String(showAllScenarios));
    toggle.addEventListener('click', () => {
      showAllScenarios = !showAllScenarios;
      renderScenarios();
    });
    scenarioChipsEl.appendChild(toggle);
  }
}

function updateFlowSvg({ s1Title, s1Sub, s2Title, s2Sub, s3Title, s3Sub, s4Title, s4Sub, status }) {
  const strokeColor = status === 'blocked' ? '#dc2626' : status === 'warn' ? '#d97706' : '#4f46e5';
  const fillSoft = status === 'blocked' ? '#fef2f2' : status === 'warn' ? '#fffbeb' : '#eef2ff';

  document.getElementById('svg-s1-title').textContent = s1Title;
  document.getElementById('svg-s1-sub').textContent = s1Sub;
  document.getElementById('svg-s2-title').textContent = s2Title;
  document.getElementById('svg-s2-sub').textContent = s2Sub;
  document.getElementById('svg-s3-title').textContent = s3Title;
  document.getElementById('svg-s3-sub').textContent = s3Sub;
  document.getElementById('svg-s4-title').textContent = s4Title;
  document.getElementById('svg-s4-sub').textContent = s4Sub;

  ['svg-stage-1', 'svg-stage-2', 'svg-stage-3', 'svg-stage-4'].forEach((id) => {
    const rect = document.querySelector(`#${id} rect`);
    rect.setAttribute('stroke', strokeColor);
    rect.setAttribute('fill', fillSoft);
  });

  ['edge-1-2', 'edge-2-3', 'edge-3-4'].forEach((id) => {
    const edge = document.getElementById(id);
    edge.setAttribute('stroke', strokeColor);
    edge.setAttribute('marker-end', status === 'warn' ? 'url(#arrow-warn)' : 'url(#arrow-active)');
  });
}

const runTrailAuditBtn = document.getElementById('run-trail-audit-btn');
const trailAuditBadge = document.getElementById('trail-audit-badge');
const trailAuditOutput = document.getElementById('trail-audit-output');

function runTrailAuditDemo() {
  if (!trailAuditOutput || !trailAuditBadge) return;
  const findings = [
    {
      pattern: 'billing :: exported monthly invoice totals',
      count: 4,
      action: 'Use saved data or a local model for this task'
    },
    {
      pattern: 'ops :: checked weekly backup heartbeat',
      count: 3,
      action: 'Use saved data or a local model for this task'
    },
    {
      pattern: 'jobs waiting for server capacity',
      count: 14,
      action: 'Route routine lookups to Light Lane (cap 16) or 0-token fast read'
    }
  ];
  trailAuditBadge.textContent = '37 events · 2 loops flagged';
  trailAuditBadge.className = 'result-badge is-warn';
  trailAuditOutput.innerHTML = findings
    .map(
      (f) => `
      <div class="worker-card">
        <div class="worker-top">
          <span>${f.pattern}</span>
          <span>${f.count}x in 7d</span>
        </div>
        <div class="worker-meta">${f.action}</div>
      </div>
    `
    )
    .join('');
}

if (runTrailAuditBtn) {
  runTrailAuditBtn.addEventListener('click', runTrailAuditDemo);
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function control(label, input) {
  const wrap = element('label', undefined, 'engine-field');
  const text = element('span', label);
  if (input.tagName === 'SELECT') input.setAttribute('aria-label', label);
  wrap.append(text, input);
  return wrap;
}

function input(name, value, options = {}) {
  const field = element('input');
  Object.assign(field, { name, value, className: 'onboard-select', required: true, ...options });
  return field;
}

function select(name, value, choices) {
  const field = element('select', undefined, 'onboard-select');
  field.name = name;
  for (const [key, label] of choices) {
    const option = element('option', label);
    option.value = key;
    field.append(option);
  }
  field.value = value;
  return field;
}

const quotaNow = (agent, plan) => (plan.lowQuota && agent.state === 'active' ? 6 : agent.quotaPct ?? 100);
// Active accounts with headroom first, then reserve, then active accounts below the 10% floor.
const quotaRank = (agent, plan) => (agent.state === 'reserve' ? 1 : quotaNow(agent, plan) < 10 ? 2 : 0);

function eligibility(node) {
  const minRam = node.kind === 'cloud' ? 4 : 2;
  const online = node.state === 'online' && !(node.kind === 'local' && pcOfflineToggle.checked);
  const gaps = [];
  if (!online) gaps.push(node.state === 'draining' ? 'draining' : 'offline');
  if (node.ram < minRam) gaps.push(`needs ${minRam} GiB free RAM`);
  if (node.disk < 10) gaps.push('needs 10 GiB free disk');
  return gaps;
}

function setup(kind, id, trigger) {
  setupKind = kind;
  editedId = id;
  setupReturnFocus = trigger;
  const item = sections[kind].items.find(row => row.id === id);
  const fields = byId('setup-fields');
  const error = byId('setup-error');
  error.textContent = '';
  let title;
  let note;
  if (kind === 'nodes') {
    title = item ? 'Edit Node' : 'Add Node';
    note = 'CLI tasks require at least 2 GiB free RAM locally or 4 GiB in the cloud, and 10 GiB free disk.';
    fields.replaceChildren(
      control('Node ID', input('id', item?.id ?? '', { readOnly: Boolean(item), pattern: '[a-z0-9]+(?:-[a-z0-9]+)*', maxLength: 32, placeholder: 'cloud-b' })),
      control('Location', select('kind', item?.kind ?? 'cloud', [['cloud', 'Cloud worker'], ['local', 'Local machine']])),
      control('Free RAM (GiB)', input('ram', item?.ram ?? 4, { type: 'number', min: 0, max: 4096 })),
      control('Free disk (GiB)', input('disk', item?.disk ?? 10, { type: 'number', min: 0, max: 65536 })),
      control('Status', select('state', item?.state ?? 'online', [['online', 'Online'], ['draining', 'Draining'], ['inactive', 'Offline']])),
    );
  } else if (kind === 'agents') {
    title = item ? 'Edit Agent' : 'Add Agent';
    note = 'Run the vendor login on the selected machine. In this demo, choose the sign-in status to see how it affects routing.';
    fields.replaceChildren(
      control('Vendor CLI', select('name', item?.name ?? 'Codex', cliNames.map(name => [name, name]))),
      control('Node', select('node', item?.node ?? nodes[0].id, nodes.map(node => [node.id, node.id]))),
      control('Readiness', select('state', item?.state ?? 'pending_sign_in', [
        ['pending_sign_in', 'Pending sign-in'], ['active', 'Ready'], ['reserve', 'Ready · reserve'],
        ['off', 'Disabled'], ['expired', 'Expired'],
      ])),
    );
  } else {
    title = item ? 'Edit Inference API' : 'Add Inference API';
    note = 'Use fictional models here. In the engine, configure the API key, model names and optional base URL in the worker environment.';
    fields.replaceChildren(
      control('Gateway', select('name', item?.name ?? 'SambaNova', gatewayNames.map(name => [name, name]))),
      control('Fast model', input('fast', item?.fast ?? 'example-fast', { required: false, maxLength: 64 })),
      control('Think model', input('think', item?.think ?? '', { required: false, maxLength: 64 })),
      control('Status', select('state', item?.state ?? 'active', [['active', 'Active'], ['reserve', 'Reserve'], ['off', 'Disabled']])),
    );
  }
  byId('setup-heading').textContent = title;
  byId('setup-note').textContent = note;
  setupDialog.showModal();
}

setupForm.addEventListener('submit', event => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(setupForm));
  const { items } = sections[setupKind];
  const item = items.find(row => row.id === editedId);
  let record;
  if (setupKind === 'nodes') {
    record = { ...data, id: item?.id ?? data.id, ram: Number(data.ram), disk: Number(data.disk) };
  } else if (setupKind === 'agents') {
    record = { ...data, id: `${data.node}:${data.name.toLowerCase()}` };
  } else {
    record = { ...data, id: data.name.toLowerCase(), fast: data.fast.trim(), think: data.think.trim() };
    if (!record.fast && !record.think) {
      byId('setup-error').textContent = 'Enter a fictional model for Fast or Think.';
      return;
    }
  }
  if (items.some(row => row !== item && row.id === record.id)) {
    byId('setup-error').textContent = setupKind === 'agents' ? 'This node already has that CLI.' : 'This entry already exists.';
    return;
  }
  if (item) Object.assign(item, record);
  else items.push({ ...record, cost: cost(0) });
  renderSections();
  dispatchTask();
  setupDialog.close();
});

byId('setup-cancel').addEventListener('click', () => setupDialog.close());
setupDialog.addEventListener('close', () => {
  const replacement = byId(sections[setupKind].grid).querySelector(`[data-record="${CSS.escape(editedId ?? '')}"] button`);
  (setupReturnFocus?.isConnected ? setupReturnFocus : replacement ?? document.querySelector(`[data-setup="${setupKind}"]`))?.focus();
});
for (const button of document.querySelectorAll('[data-setup]')) {
  button.addEventListener('click', () => setup(button.dataset.setup, undefined, button));
}

function renderSections() {
  for (const [kind, { items, grid }] of Object.entries(sections)) {
    const cards = items.map(item => {
      const card = element('article', undefined, 'account-card');
      card.dataset.record = item.id;
      const title = element('div', undefined, 'account-top');
      const badge = element('span', stateOf(item), 'result-badge');
      title.append(element('strong', nameOf(item), 'account-name'), badge);
      let description;
      if (kind === 'nodes') {
        const gaps = eligibility(item);
        badge.textContent = gaps.length ? gaps.join(' · ') : 'CLI eligible';
        badge.classList.add(gaps.length ? 'is-warn' : 'is-ok');
        description = `${item.kind === 'cloud' ? 'Cloud worker' : 'Local machine'} · ${item.ram} GiB free RAM · ${item.disk} GiB free disk`;
      } else if (kind === 'agents') {
        description = item.state === 'pending_sign_in' ? 'Sign in on this node to enable routing.' : 'One local login on this node.';
      } else {
        const models = [item.fast && `Fast · ${item.fast}`, item.think && `Think · ${item.think}`].filter(Boolean);
        description = models.join(' / ');
      }
      const actions = element('div', undefined, 'account-actions');
      const edit = element('button', 'Edit', 'acct-mini-btn');
      edit.type = 'button';
      edit.setAttribute('aria-label', `Edit ${nameOf(item)}`);
      edit.addEventListener('click', () => setup(kind, item.id, edit));
      if (item.subscription_policy) {
        badge.textContent = item.subscription_policy === 'owner_locked' ? 'Locked by owner' : 'Shared reserve';
        badge.classList.add('policy-badge');
        description = item.subscription_policy === 'owner_locked'
          ? 'Locked by the owner. No checks, edits or routing.'
          : 'Reserve seat. A daily status check uses zero tokens.';
      }
      if (item.subscription_policy !== 'owner_locked') actions.append(edit);
      card.append(title, element('p', description, 'tb-card-meta'), actions);
      return card;
    });
    byId(grid).replaceChildren(...cards);
    renderCostRows(kind);
  }
  byId('console-status-text').textContent = `${nodes.filter(node => node.state === 'online' &&
    !(node.kind === 'local' && pcOfflineToggle.checked)).length} nodes online`;
  renderCostTotals();
  renderBankModels();
}

function eligibleGateways(role) {
  return gateways.filter(gateway => countsTowardTotal(gateway) && gateway[role]);
}

function renderBankModels() {
  for (const role of ['fast', 'think']) {
    const models = eligibleGateways(role).map(gateway => `${gateway.name} · ${gateway[role]}`);
    byId(`${role}-bank-models`).textContent = models.join(' / ') || 'No eligible models';
  }
}

function runBankDemo(prompts) {
  const routes = prompts.map(prompt => {
    const plan = classifyPrompt(prompt);
    const role = plan.tier.toLowerCase();
    const [gateway] = demoBank.order(eligibleGateways(role), role, 100);
    if (!gateway) return `${plan.tier} · No eligible model`;
    const settle = demoBank.reserve(gateway, 100);
    settle(100);
    demoBank.recordTier(role, gateway);
    return `${plan.tier} · ${gateway.name} · ${gateway[role]}`;
  });
  byId('bank-result').textContent = routes.join(' | ');
}

const fastBankPrompt = 'Summarize this release changelog into five bullets.';
const thinkBankPrompt = 'Design a migration plan and then verify the rollback strategy.';
for (const button of document.querySelectorAll('[data-bank]')) {
  button.addEventListener('click', () => runBankDemo([button.dataset.bank === 'fast' ? fastBankPrompt : thinkBankPrompt]));
}
byId('try-bank-batch').addEventListener('click', () => runBankDemo(Array(4).fill(fastBankPrompt)));
byId('reset-banks').addEventListener('click', () => {
  demoBank = createDualTokenBank({ now: () => demoNow });
  byId('bank-result').textContent = 'Demo credits restored.';
});

function renderCostRows(kind) {
  const rows = sections[kind].items.map(item => {
    const row = element('div', undefined, 'cost-row account-card');
    const heading = element('div', undefined, 'account-top');
    const total = element('output', undefined, 'account-name');
    heading.append(element('strong', nameOf(item), 'account-name'), total);
    if (item.ownerLocked || item.owner_locked || item.subscription_policy === 'owner_locked') {
      total.textContent = 'Read-only locked account · excluded';
      row.append(heading);
      return row;
    }
    const fields = element('div', undefined, 'cost-fields');
    const price = input('monthly', item.cost.monthly, { type: 'number', min: 0, max: 10000000, step: 'any' });
    const currency = select('currency', item.cost.currency, [['INR', '₹'], ['USD', '$']]);
    const shared = input('shared', '', { type: 'checkbox', required: false });
    shared.checked = item.cost.shared ?? item.cost.share !== 100;
    const share = input('share', item.cost.share, { type: 'number', min: 0, max: 100, step: 'any' });
    const shareField = control('Share %', share);
    shareField.hidden = !shared.checked;
    fields.append(control('Monthly amount', price), control('Cost currency', currency),
      control('Shared account', shared), shareField);
    const refresh = () => {
      const shown = formatCost(effectiveCost(item.cost));
      total.textContent = countsTowardTotal(item) ? shown : `${shown} · excluded`;
    };
    const error = element('p', '');
    error.setAttribute('role', 'alert');
    fields.append(error);
    fields.addEventListener('input', () => {
      error.textContent = !price.validity.valid ? 'Enter a valid non-negative monthly cost.' :
        shared.checked && !share.validity.valid ? 'Share must be between 0 and 100 percent.' : '';
      shareField.hidden = !shared.checked;
      if (!price.validity.valid || (shared.checked && !share.validity.valid)) return;
      item.cost = { monthly: price.valueAsNumber, currency: currency.value, shared: shared.checked,
        share: shared.checked ? share.valueAsNumber : 100 };
      refresh();
      renderCostTotals();
    });
    fields.addEventListener('focusout', event => {
      if ((event.target === price || event.target === share) && !event.target.validity.valid) {
        event.target.value = item.cost[event.target.name];
      }
    });
    refresh();
    row.append(heading, fields);
    return row;
  });
  const sum = element('p', undefined, 'section-cost-total');
  byId(`${kind}-cost`).replaceChildren(...rows, sum);
}

function renderCostTotals() {
  const allItems = Object.values(sections).flatMap(section => section.items);
  const combined = formatCost(totalCost(allItems));
  byId('total-cost-value').textContent = combined;
  const breakdown = [];
  for (const [kind, section] of Object.entries(sections)) {
    const amount = formatCost(totalCost(section.items));
    byId(`${kind}-cost`).querySelector('.section-cost-total').textContent = `Monthly subtotal ${amount}`;
    document.querySelector(`[aria-controls="${kind}-cost"] .cost-bar-value`).textContent = amount;
    breakdown.push(element('dt', section.label), element('dd', amount));
  }
  breakdown.push(element('dt', 'Monthly total'), element('dd', combined));
  byId('total-cost-breakdown').replaceChildren(...breakdown);
}

for (const button of document.querySelectorAll('button[aria-controls$="-cost"]')) {
  button.addEventListener('click', () => {
    const region = byId(button.getAttribute('aria-controls'));
    region.hidden = !region.hidden;
    button.setAttribute('aria-expanded', String(!region.hidden));
  });
}
byId('total-cost').addEventListener('click', () => costDialog.showModal());
costDialog.addEventListener('close', () => byId('total-cost').focus());

function renderLogicInspector(plan) {
  byId('classify-preview-badge').textContent = `${plan.tier} · ${plan.lane}`;
  byId('logic-directives').textContent = plan.directiveParts.join(' · ') || 'Auto';
  byId('logic-directives-why').textContent = plan.hadQuoted ? 'Quoted routing instructions ignored' : '';
  byId('logic-tier').textContent = `${plan.tier} · ${plan.lane}`;
  byId('logic-tier-why').textContent = `${plan.executionTier} · ${plan.tierWhy}`;
  byId('logic-host').textContent = plan.localityLabel;
  byId('logic-host-why').textContent = plan.localityWhy;
  byId('logic-chain').textContent = plan.isTier0 ? 'Local read' : plan.namedEngine === 'inference'
    ? 'Inference APIs' : plan.namedEngine ? plan.namedEngine : 'Local CLIs, then APIs for Fast';
  byId('logic-chain-why').textContent = plan.capability.replaceAll('_', ' ');
}

function dispatchTask() {
  const plan = classifyPrompt(customPromptInput.value);
  renderLogicInspector(plan);
  const trace = [`${plan.tier} · ${plan.tierWhy}`,
    plan.isTier0 ? `Execution tier ${plan.executionTier}. No model is needed.`
      : `Execution tier ${plan.executionTier}. The model is picked from the live catalog when the job starts.`];
  const taskNodes = [...nodes].sort((a, b) => Number(a.kind === 'local') - Number(b.kind === 'local'));
  const bankRole = plan.tier.toLowerCase();
  const results = [];
  let failedApi;
  const heldByGate = byId('background-manual-toggle').checked && !plan.isTier0;
  if (plan.locality === 'parallel' && !heldByGate) {
    trace.push(`Front door · ${plan.workers.length || 4} subtasks planned after one quota pulse. Text-only services stay off code, write and browse lanes.`);
  }
  if (heldByGate) {
    trace.push('Autonomy gate · this project is manual. The background run is refused until the project opts in (autonomy: auto) or you approve this one run.');
  } else if (plan.isTier0) {
    trace.push('Answered with the local status fixture.');
    results.push({ name: 'Local read', node: 'pc-a' });
  } else {
    for (const node of taskNodes) {
      if (plan.locality === 'pc-only' && node.kind !== 'local') continue;
      const gaps = eligibility(node);
      const clis = agents.filter(agent => agent.node === node.id && countsTowardTotal(agent) &&
        plan.preferredProviders.includes(agent.name.toLowerCase())).sort((a, b) =>
          quotaRank(a, plan) - quotaRank(b, plan) ||
          plan.preferredProviders.indexOf(a.name.toLowerCase()) - plan.preferredProviders.indexOf(b.name.toLowerCase()));
      const cli = !gaps.length && clis[0];
      if (cli) {
        const pulse = clis.map(agent => `${agent.name} ${quotaNow(agent, plan)}%`).join(', ');
        trace.push(`${node.id} · Quota pulse: ${pulse} left.`);
        if (cli.state === 'reserve' && clis.some(agent => agent.state === 'active')) {
          trace.push(`${node.id} · Active accounts are below the 10% floor. Work spills over to reserve ${cli.name}.`);
        }
        trace.push(`${node.id} · ${cli.name} ready with ${node.ram} GiB RAM and ${node.disk} GiB disk.`);
        results.push({ name: cli.name, node: node.id });
      } else {
        trace.push(`${node.id} · ${plan.namedEngine === 'inference' ? 'inference requested' : gaps.join(', ') || 'no eligible CLI'}.`);
        const apiAllowed = !plan.agentic && (plan.namedEngine === 'inference' || (!plan.namedEngine && plan.tier === 'Fast'));
        if (plan.agentic && (plan.namedEngine === 'inference' || plan.tier === 'Fast')) trace.push('Text-only gateways skipped: this job writes files or uses tools.');
        const online = node.state === 'online' && !(node.kind === 'local' && pcOfflineToggle.checked);
        if (!apiAllowed || !online) continue;
        for (const gateway of demoBank.order(eligibleGateways(bankRole), bankRole, 100)) {
          if (failedApi === gateway.id) continue;
          if (!failedApi && byId('sim-429-toggle').checked) {
            failedApi = gateway.id;
            trace.push(`${gateway.name} · simulated HTTP 429. Cooling down.`);
            continue;
          }
          const used = demoBank.reserve(gateway, 100);
          used(100);
          demoBank.recordTier(bankRole, gateway);
          trace.push(`${gateway.name} · ${gateway[bankRole]} · simulated response on ${node.id}.`);
          results.push({ name: gateway.name, node: node.id });
          break;
        }
      }
      if (results.length && plan.locality !== 'parallel') break;
    }
  }
  if (!results.length && !heldByGate) trace.push(plan.locality === 'pc-only' && pcOfflineToggle.checked
    ? 'PC offline. Task queued for the local machine.' : 'No eligible route. Check node capacity, sign-in or API configuration.');
  byId('decision-log').replaceChildren(...trace.map(entry => element('li', entry)));
  const cards = results.map(({ name, node }, index) => {
    const card = element('div', undefined, 'worker-card');
    const context = plan.workers[index] ?? plan.title;
    card.append(element('div', `${name} · ${node}`, 'worker-top'), element('div', context, 'worker-meta'));
    return card;
  });
  byId('workers-list').replaceChildren(...(cards.length ? cards : [element('div', 'No worker dispatched.', 'log-placeholder')]));
  byId('worker-count-badge').textContent = `${results.length} ${results.length === 1 ? 'worker' : 'workers'}`;
  byId('decision-summary-badge').textContent = results.length ? (failedApi ? 'Failover' : 'Complete') : (heldByGate ? 'Needs opt-in' : 'Held');
  const [first] = results;
  byId('flow-route-badge').textContent = first ? `${first.node} · ${first.name}` : (heldByGate ? 'Held by the autonomy gate' : 'No eligible route');
  updateFlowSvg({ s1Title: plan.tier, s1Sub: plan.lane, s2Title: first?.node ?? 'Held',
    s2Sub: 'Free RAM and disk', s3Title: first?.name ?? 'Unavailable', s3Sub: failedApi ? '429 failover' : 'Route checked',
    s4Title: first ? 'Complete' : 'Held', s4Sub: 'Simulated output', status: first ? (failedApi ? 'warn' : 'ok') : 'blocked' });
}

byId('dispatch-btn').addEventListener('click', dispatchTask);
customPromptInput.addEventListener('input', () => renderLogicInspector(classifyPrompt(customPromptInput.value)));
customPromptInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    dispatchTask();
  }
});
attachToggle.addEventListener('change', dispatchTask);
byId('background-manual-toggle').addEventListener('change', dispatchTask);
pcOfflineToggle.addEventListener('change', () => { renderSections(); dispatchTask(); });
byId('sim-429-toggle').addEventListener('change', dispatchTask);
byId('try-inference').addEventListener('click', () => {
  customPromptInput.value = 'Use inference in fast mode: summarize this release note.';
  byId('sim-429-toggle').checked = true;
  renderScenarios();
  dispatchTask();
});

renderSections();
renderScenarios();
dispatchTask();
