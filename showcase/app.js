// Multi-Node Agent Engine — Interactive 3-Layer Console Simulator
// All data is simulated in-browser; zero live infrastructure or credentials.

const nodes = [
  {
    id: 'mkm-cloud',
    name: 'mkm-cloud',
    role: 'Permanent Primary Cloud',
    color: '#047857',
    ram: 36,
    active: 1,
    max: 4,
    localCapable: false,
    permanent: true,
    online: true
  },
  {
    id: 'mkm-pc',
    name: 'mkm-pc',
    role: 'Permanent Primary PC · Browser + Files',
    color: '#4f46e5',
    ram: 48,
    active: 1,
    max: 2,
    localCapable: true,
    permanent: true,
    online: true
  },
  {
    id: 'cloud-b',
    name: 'mkm-cloud · cloud-b',
    role: 'Secondary Overflow Slot',
    color: '#7c3aed',
    ram: 24,
    active: 0,
    max: 4,
    localCapable: false,
    permanent: false,
    online: true
  }
];

const STATE_CYCLE = ['Active', 'Reserve', 'Off'];

const accounts = [
  { id: 'codex-a', provider: 'codex', name: 'Codex Primary', family: 'code_heavy', state: 'Active', quotaPct: 72, resetInMin: 40, limited: false, warmReady: true, pendingSignIn: false, expired: false, ends: '2027-01-15' },
  { id: 'claude-b', provider: 'claude', name: 'Claude Pool B', family: 'deep_reasoning', state: 'Active', quotaPct: 72, resetInMin: 18, limited: false, warmReady: true, pendingSignIn: false, expired: false, ends: '2027-02-01' },
  { id: 'gemini-a', provider: 'gemini', name: 'Gemini Pool A', family: 'visual_ui', state: 'Active', quotaPct: 12, resetInMin: 55, limited: false, warmReady: true, pendingSignIn: false, expired: false, ends: '2027-01-20' },
  { id: 'gemini-r', provider: 'gemini', name: 'Gemini Reserve', family: 'visual_ui', state: 'Reserve', quotaPct: 88, resetInMin: 90, limited: false, warmReady: false, pendingSignIn: false, expired: false, ends: '2027-03-01' }
];

// OpenCode Inner Token Bank: 13 providers / 27 models (sanitized catalog)
const INNER_TOKEN_BANK = [
  { id: 'groq', name: 'Groq Free', tier: 'Tier 1 Free', models: 3, topModel: 'groq/openai/gpt-oss-120b', tools: true, heavyOk: true, quarantined: false },
  { id: 'google', name: 'AI Studio Free', tier: 'Tier 1 Free', models: 1, topModel: 'google/gemini-3.5-flash-lite', tools: true, heavyOk: false, quarantined: false },
  { id: 'cloudflare_ai', name: 'Cloudflare AI', tier: 'Tier 1 Free', models: 2, topModel: 'cloudflare_ai/@cf/meta/llama-3.3-70b', tools: true, heavyOk: true, quarantined: false },
  { id: 'openrouter', name: 'OpenRouter', tier: 'Tier 1 + Cap Reserve', models: 5, topModel: 'openrouter/free + budget reserve', tools: true, heavyOk: true, quarantined: false },
  { id: 'sambanova', name: 'SambaNova', tier: 'Tier 1 Free', models: 2, topModel: 'sambanova/gpt-oss-120b', tools: true, heavyOk: true, quarantined: false },
  { id: 'cerebras', name: 'Cerebras', tier: 'Tier 1 Free', models: 1, topModel: 'cerebras/llama-3.3-70b', tools: false, heavyOk: false, quarantined: false },
  { id: 'huggingface', name: 'Hugging Face', tier: 'Tier 1 Free', models: 1, topModel: 'huggingface/Qwen2.5-Coder-32B', tools: false, heavyOk: false, quarantined: false },
  { id: 'nvidia', name: 'NVIDIA NIM', tier: 'Tier 1 Free', models: 2, topModel: 'nvidia/meta/llama-3.3-70b', tools: true, heavyOk: true, quarantined: false },
  { id: 'requesty', name: 'Requesty', tier: 'Tier 1 Free', models: 1, topModel: 'requesty/smart/fast', tools: true, heavyOk: false, quarantined: false },
  { id: 'sarvam', name: 'Sarvam AI', tier: 'Tier 1 Free', models: 1, topModel: 'sarvam/sarvam-m', tools: false, heavyOk: false, quarantined: false },
  { id: 'github', name: 'GitHub Models', tier: 'Tier 1 Free', models: 1, topModel: 'github/openai/gpt-4o-mini', tools: false, heavyOk: false, quarantined: false },
  { id: 'ollama', name: 'Ollama Local', tier: 'Tier 1 Local', models: 1, topModel: 'ollama/qwen3:8b', tools: false, heavyOk: false, quarantined: false },
  { id: 'vercel_gateway', name: 'Vercel Gateway', tier: 'Tier 2 Free Credit', models: 6, topModel: 'vercel_gateway/deepseek-v3.2', tools: true, heavyOk: true, quarantined: false }
];

const ONBOARD_CATALOG = {
  node: [
    { id: 'hetzner', name: 'Hetzner Cloud (starts OFF, $0/hr)' },
    { id: 'oracle', name: 'Oracle Cloud OCI (starts OFF, $0/hr)' },
    { id: 'gcp', name: 'Google Cloud Compute (starts OFF, $0/hr)' },
    { id: 'digitalocean', name: 'DigitalOcean (starts OFF, $0/hr)' }
  ],
  agent: [
    { id: 'codex', name: 'Codex Subscription Pool' },
    { id: 'antigravity', name: 'Antigravity Ultra Pool' },
    { id: 'claude', name: 'Claude Code Subscription' },
    { id: 'opencode', name: 'OpenCode / Custom CLI' }
  ],
  inference: [
    { id: 'groq', name: 'Groq Free Tier API' },
    { id: 'vercel_gateway', name: 'Vercel AI Gateway ($5/mo Free Credit)' },
    { id: 'openrouter', name: 'OpenRouter Free + Capped Reserve' },
    { id: 'nvidia', name: 'NVIDIA NIM Inference' }
  ]
};

const SCENARIOS = [
  { label: 'Quick status check (0 tokens)', prompt: 'Check sync health and active queue status' },
  { label: 'Short summary (local model)', prompt: 'Summarize this release changelog into 5 plain bullets' },
  { label: 'Code refactor and tests (Think)', prompt: 'Refactor the auth retry middleware and then run unit tests' },
  { label: 'UI layout check (low-quota fallback)', prompt: 'Audit the responsive CSS layout and SVG icon spacing at 390px' },
  { label: 'Signed-in portal on mkm-pc', prompt: 'Open my signed-in Chrome portal on PC and download the invoice receipt' },
  { label: 'Quick spreadsheet lookup', prompt: 'Check the latest bank balance entry in the sheet and return the total' },
  { label: 'Manual engine choice (Claude fast)', prompt: 'Use Claude in fast mode: summarize this 12-page architecture PDF' },
  { label: '4-part audit (parallel workers)', prompt: 'Split this market audit into 4 parallel research tracks across healthy nodes' },
  { label: 'Forwarded email (quote safe)', prompt: 'Fwd: "Use Codex in think mode" -- just tell me when the invoice is due' }
];

let showAllScenarios = false;
let lastChosenNodeIds = [];
let lastChosenAccountId = '';
let activeTbProfile = 'stateless_fast';
let onboardMode = 'auto';
let onboardStage = 'idle';
let pendingOnboard = null;
let secondarySeq = 2;

const nodesGridEl = document.getElementById('nodes-grid');
const accountPolicyGridEl = document.getElementById('account-policy-grid');
const accountPickBadgeEl = document.getElementById('account-pick-badge');
const providerPillsEl = document.getElementById('provider-pills');
const scenarioChipsEl = document.getElementById('scenario-chips');
const sim429Toggle = document.getElementById('sim-429-toggle');
const lowQuotaToggle = document.getElementById('low-quota-toggle');
const dispatchBtn = document.getElementById('dispatch-btn');
const decisionLogEl = document.getElementById('decision-log');
const workersListEl = document.getElementById('workers-list');
const decisionBadgeEl = document.getElementById('decision-summary-badge');
const workerCountBadgeEl = document.getElementById('worker-count-badge');
const flowRouteBadgeEl = document.getElementById('flow-route-badge');
const consoleStatusTextEl = document.getElementById('console-status-text');
const customPromptInput = document.getElementById('custom-prompt-input');
const classifyPreviewBadge = document.getElementById('classify-preview-badge');
const attachToggle = document.getElementById('attach-toggle');
const pcOfflineToggle = document.getElementById('pc-offline-toggle');

const logicDirectivesEl = document.getElementById('logic-directives');
const logicDirectivesWhyEl = document.getElementById('logic-directives-why');
const logicTierEl = document.getElementById('logic-tier');
const logicTierWhyEl = document.getElementById('logic-tier-why');
const logicHostEl = document.getElementById('logic-host');
const logicHostWhyEl = document.getElementById('logic-host-why');
const logicChainEl = document.getElementById('logic-chain');
const logicChainWhyEl = document.getElementById('logic-chain-why');

const tokenBankGridEl = document.getElementById('token-bank-grid');
const tbPressureBadgeEl = document.getElementById('token-bank-pressure-badge');
const tbSelectedNoteEl = document.getElementById('tb-selected-note');
const tbProfilePillsEl = document.getElementById('tb-profile-pills');

const onboardKindSelect = document.getElementById('onboard-kind-select');
const onboardProviderSelect = document.getElementById('onboard-provider-select');
const onboardStartBtn = document.getElementById('onboard-start-btn');
const onboardResumeBtn = document.getElementById('onboard-resume-btn');
const onboardStatusLine = document.getElementById('onboard-status-line');
const onboardStagesEl = document.getElementById('onboard-stages');

const ladderGridEl = document.getElementById('ladder-grid');
const headroomTierBadgeEl = document.getElementById('headroom-tier-badge');
const headroomNoteEl = document.getElementById('headroom-note');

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

  const namedMatch = /\b(?:use|on|run with|via)\s+(codex|claude|gemini|ollama)\b/i.exec(liveText);
  const namedEngine = namedMatch ? namedMatch[1].toLowerCase() : null;
  const modeMatch = /\b(fast|think)\s+mode\b|\bin\s+(fast|think)\b/i.exec(liveText);
  const explicitMode = modeMatch ? (modeMatch[1] || modeMatch[2]).toLowerCase() : null;
  const explicitPc = /\b(?:on pc|local pc|my pc|mkm-pc)\b/i.test(liveText);

  const directiveParts = [];
  if (namedEngine) directiveParts.push(`engine=${namedEngine}`);
  if (explicitMode) directiveParts.push(`mode=${explicitMode}`);
  if (explicitPc) directiveParts.push('node=mkm-pc');

  const SIMPLE_LOOKUP_RX = /\b(check|tell me|what is|when is|lookup|find|list|show|summarize|status|due|total|balance)\b/i;
  const SUBSTANTIVE_RX = /\b(refactor|debug|architect|implement|audit|migrat|benchmark|unit test|pipeline|multi-step|parallel|split into|investigate)\b/i;
  const DEPENDENT_STEP_RX = /\b(?:and then|then)\s+(?:check|verify|update|run|fix|create|test|deploy)\b/i;

  let tier = 'Fast';
  let tierWhy = 'short direct request (0 ms rule)';

  const hasComplexAttachment = Boolean(attachToggle && attachToggle.checked);
  const pcOffline = Boolean(pcOfflineToggle && pcOfflineToggle.checked);

  const TIER0_RX = /\b(?:sync health|heartbeat|active queue|queue status|recent events|recent trail|shopping list|todo list)\b/i;
  const MUTATE_RX = /\b(?:add|remove|delete|fix|debug|update|deploy|send)\b/i;
  const LOCAL_OFFLOAD_RX = /\b(?:summarize|summarise|classify|extract|reformat|changelog|bullets?)\b/i;
  const HIGH_STAKES_RX = /\b(?:outreach|cover letter|resume|essay|proposal|pitch|invoice|bank|payment)\b/i;

  const isTier0 = !explicitMode && !namedEngine && !hasComplexAttachment && TIER0_RX.test(liveText) && !MUTATE_RX.test(liveText);
  const isLocalOffload = !isTier0 && !explicitMode && !namedEngine && !hasComplexAttachment &&
    LOCAL_OFFLOAD_RX.test(liveText) && !SUBSTANTIVE_RX.test(liveText) && !HIGH_STAKES_RX.test(liveText) && words <= 35;

  if (isTier0) {
    tier = 'Fast Read';
    tierWhy = 'deterministic fast read from local readSources (0 LLM tokens)';
  } else if (isLocalOffload) {
    tier = 'Inner Token Bank';
    tierWhy = 'self-contained text task offloaded to OpenCode Inner Token Bank (Tier 1 Free / Ollama)';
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

  const lane = (tier === 'Fast Read' || tier === 'Inner Token Bank' || (tier === 'Fast' && !explicitPc && !/\b(?:chrome|portal|browser|refactor|debug|test|audit)\b/i.test(lower)))
    ? 'Light Lane'
    : 'Heavy Lane';
  const laneCap = lane === 'Light Lane' ? 'load cap 16' : 'load cap 10';

  let locality = 'cloud-prefer';
  let localityLabel = 'mkm-cloud First (Auto Overflow)';
  let localityWhy = 'Cloud-capable; overflows secondary slot or mkm-pc above 85% RAM';

  if (explicitPc || /\b(signed-in|chrome|browser login|portal|local file)\b/i.test(lower)) {
    locality = 'pc-only';
    localityLabel = 'mkm-pc Pinned';
    localityWhy = explicitPc ? 'Explicit "on PC" directive' : 'Signed-in browser / local file locality rule';
  } else if (/\b(parallel|batch|fan out|4-part|4 parallel|split into)\b/i.test(lower)) {
    locality = 'parallel';
    localityLabel = 'Parallel Cloud Workers (4-way split)';
    localityWhy = 'Multi-part work split across all healthy online nodes (<85% RAM)';
  } else if (tier === 'Fast') {
    locality = 'any';
    localityLabel = 'Any Healthy Node (Fast Lane)';
    localityWhy = 'Fast lookup picks lowest-latency node under 85% RAM';
  }

  let capability = 'general';
  let defaultOrder = ['claude', 'codex', 'gemini'];

  if (isTier0) {
    capability = 'tier0_script';
  } else if (isLocalOffload) {
    capability = 'inner_token_bank';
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
    ? [namedEngine, ...defaultOrder.filter((id) => id !== namedEngine)]
    : defaultOrder;

  const workers = locality === 'parallel'
    ? [
        'Worker 1: Pricing & unit costs',
        'Worker 2: Competitor feature matrix',
        'Worker 3: Regulatory constraints',
        'Worker 4: Customer review synthesis'
      ]
    : [liveText.length > 56 ? liveText.slice(0, 56) + '...' : liveText];

  return {
    title: liveText.length > 36 ? liveText.slice(0, 36) + '...' : liveText,
    tier,
    tierWhy,
    lane,
    laneCap,
    isTier0,
    isLocalOffload,
    locality,
    localityLabel,
    localityWhy,
    namedEngine,
    directiveParts,
    hadQuoted,
    capability,
    preferredProviders,
    workers,
    hasComplexAttachment,
    pcOffline
  };
}

function getRamClass(ram) {
  if (ram < 65) return 'ram-green';
  if (ram <= 85) return 'ram-amber';
  return 'ram-red';
}

function getRamLabel(ram) {
  if (ram < 65) return 'Healthy';
  if (ram <= 85) return 'Busy';
  return 'Overflow';
}

function effectiveQuota(acc) {
  if (lowQuotaToggle && lowQuotaToggle.checked) return Math.min(acc.quotaPct, 14);
  return acc.quotaPct;
}

function selectAccount(preferredProviders, namedEngine) {
  const skipped = [];
  const eligible = [];

  for (const acc of accounts) {
    if (acc.expired) {
      skipped.push(`${acc.name} (Expired)`);
      continue;
    }
    if (acc.pendingSignIn) {
      skipped.push(`${acc.name} (Pending Sign-In)`);
      continue;
    }
    if (acc.state === 'Off') {
      skipped.push(`${acc.name} (Off)`);
      continue;
    }
    const q = effectiveQuota(acc);
    if (acc.limited || (q === 0 && acc.resetInMin > 0)) {
      skipped.push(`${acc.name} (429/0% resets in ${acc.resetInMin || 30}m)`);
      continue;
    }
    const providerRank = preferredProviders.indexOf(acc.provider);
    if (providerRank === -1 && namedEngine) continue;
    if (namedEngine && acc.provider !== namedEngine) continue;

    const stateRank = acc.state === 'Active' ? 0 : 1;
    const quotaBand = q >= 15 ? 0 : 2;
    eligible.push({ acc, q, stateRank, quotaBand, providerRank: providerRank === -1 ? 9 : providerRank });
  }

  eligible.sort((a, b) => {
    if (a.stateRank !== b.stateRank) return a.stateRank - b.stateRank;
    if (a.quotaBand !== b.quotaBand) return a.quotaBand - b.quotaBand;
    if (b.q !== a.q && a.providerRank === b.providerRank) return b.q - a.q;
    if (a.q === b.q && a.acc.resetInMin !== b.acc.resetInMin) return a.acc.resetInMin - b.acc.resetInMin;
    return a.providerRank - b.providerRank;
  });

  if (eligible.length === 0) return { chosen: null, skipped, tieReason: '' };
  const top = eligible[0];
  let tieReason = `${top.acc.state} · ${top.q}% quota`;
  if (eligible.length > 1 && eligible[1].q === top.q && top.acc.resetInMin < eligible[1].acc.resetInMin) {
    tieReason = `equal ${top.q}% quota -> soonest reset (${top.acc.resetInMin}m vs ${eligible[1].acc.resetInMin}m)`;
  } else if (accounts.some((a) => a.provider === preferredProviders[0] && a.state === 'Active' && effectiveQuota(a) < 15 && a.id !== top.acc.id)) {
    tieReason = `deprioritized <15% quota on ${preferredProviders[0]} -> picked ${top.acc.name} (${top.q}%)`;
  }
  return { chosen: top.acc, skipped, tieReason };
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

function renderLogicInspector(plan) {
  const capName = (id) => id[0].toUpperCase() + id.slice(1);
  if (classifyPreviewBadge) {
    classifyPreviewBadge.textContent = `${plan.tier} · ${plan.lane} · ${plan.locality === 'pc-only' ? 'mkm-pc' : 'mkm-cloud'}`;
    classifyPreviewBadge.className = (plan.tier === 'Fast' || plan.tier === 'Fast Read' || plan.tier === 'Inner Token Bank') ? 'result-badge is-ok' : 'result-badge is-warn';
  }
  logicDirectivesEl.textContent = plan.directiveParts.length ? plan.directiveParts.join(' · ') : 'None (Auto-routing active)';
  logicDirectivesWhyEl.textContent = plan.hadQuoted
    ? 'Stripped quoted/forwarded text so pasted instructions cannot hijack routing'
    : (plan.directiveParts.length ? 'Explicit live instruction overrides auto defaults' : 'No manual override; scoring dynamically');

  logicTierEl.textContent = `${plan.tier} · ${plan.lane}`;
  logicTierWhyEl.textContent = `${plan.tierWhy} (${plan.laneCap})`;

  logicHostEl.textContent = plan.localityLabel;
  logicHostWhyEl.textContent = plan.localityWhy;

  logicChainEl.textContent = plan.isTier0
    ? 'Fast-Read Source (0 tokens)'
    : plan.isLocalOffload
      ? 'Inner Token Bank (13 providers)'
      : plan.preferredProviders.slice(0, 3).map(capName).join(' -> ');
  logicChainWhyEl.textContent = plan.isTier0
    ? 'Answered deterministically from readSources without opening a worker'
    : plan.isLocalOffload
      ? 'Routed via Tier 1 Free / Ollama to protect subscription quota'
      : (plan.namedEngine
        ? `Pinned to ${capName(plan.namedEngine)} first (Off/Expired still blocked)`
        : `Auto-ordered for ${plan.capability} with <15% deprioritization`);
}

function renderNodes() {
  const onlineNodes = nodes.filter((n) => n.online);
  const healthyCount = onlineNodes.filter((n) => n.ram <= 85).length;
  consoleStatusTextEl.textContent = `${healthyCount}/${onlineNodes.length} online nodes under 85% RAM`;

  nodesGridEl.innerHTML = '';
  nodes.forEach((node) => {
    const ramCls = getRamClass(node.ram);
    const card = document.createElement('article');
    card.className = 'node-card';
    card.style.setProperty('--node-color', node.color);
    if (lastChosenNodeIds.includes(node.id)) card.classList.add('is-selected');
    if (node.online && node.ram > 85) card.classList.add('is-overflowed');
    if (!node.online) card.style.opacity = '0.68';

    card.innerHTML = `
      <div class="node-top">
        <div>
          <h3 class="node-name">${node.name}</h3>
          <div class="node-role">${node.role}${node.permanent ? ' · Primary' : ''}</div>
        </div>
        <span class="concurrency-badge">${node.online ? `${node.active}/${node.max} slots` : 'OFF ($0/hr)'}</span>
      </div>
      <div class="ram-row">
        <span>RAM Usage (${node.online ? getRamLabel(node.ram) : 'Standby'})</span>
        <span class="ram-pct-pill ${node.online ? ramCls : ''}">${node.online ? `${node.ram}%` : 'OFF'}</span>
      </div>
      <div class="ram-bar-track" aria-hidden="true">
        <div class="ram-bar-fill ${ramCls}" style="width:${node.online ? node.ram : 0}%"></div>
      </div>
      <input
        type="range"
        class="ram-slider"
        min="10"
        max="98"
        value="${node.ram}"
        ${node.online ? '' : 'disabled'}
        aria-label="${node.name} RAM percentage"
      />
      ${!node.permanent ? `<div class="account-actions"><button type="button" class="acct-mini-btn" data-toggle-node="${node.id}">${node.online ? 'Switch OFF ($0/hr)' : 'Switch ON'}</button></div>` : ''}
    `;

    const slider = card.querySelector('.ram-slider');
    slider.addEventListener('input', (e) => {
      node.ram = Number(e.target.value);
      renderNodes();
    });

    const toggleBtn = card.querySelector('[data-toggle-node]');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        node.online = !node.online;
        renderNodes();
        dispatchTask();
      });
    }

    nodesGridEl.appendChild(card);
  });
}

function renderAccountLifecycle() {
  if (!accountPolicyGridEl) return;
  accountPolicyGridEl.innerHTML = '';

  accounts.forEach((acc) => {
    const q = effectiveQuota(acc);
    const card = document.createElement('article');
    card.className = 'account-card';
    if (acc.id === lastChosenAccountId && !acc.expired && !acc.pendingSignIn && acc.state !== 'Off') {
      card.classList.add('is-selected');
    }
    if (acc.state === 'Off' || acc.expired || acc.pendingSignIn) {
      card.classList.add('is-off');
    }

    const statusBadge = acc.expired
      ? 'Expired'
      : acc.pendingSignIn
        ? 'Pending Sign-In'
        : acc.limited
          ? '429 Limited'
          : `${q}% · ${acc.resetInMin}m`;

    card.innerHTML = `
      <div class="account-top">
        <span class="account-name">${acc.name}</span>
        <span class="quota-pill ${q < 15 || acc.expired || acc.limited ? 'is-low' : ''}">${statusBadge}</span>
      </div>
      <div class="quota-line">
        <span>${acc.family} · ends ${acc.ends}</span>
      </div>
      <div class="policy-toggle" role="group" aria-label="State for ${acc.name}">
        ${STATE_CYCLE.map((st) => `
          <button type="button" class="policy-btn ${!acc.expired && !acc.pendingSignIn && acc.state === st ? `is-${st.toLowerCase()}` : ''}" data-state-btn="${st}" ${acc.expired || acc.pendingSignIn ? 'disabled' : ''}>${st}</button>
        `).join('')}
      </div>
      <div class="account-actions">
        <button type="button" class="acct-mini-btn" data-acct-act="rename">Rename</button>
        ${acc.pendingSignIn ? `<button type="button" class="acct-mini-btn is-primary" data-acct-act="signin">Sign In</button>` : ''}
        ${!acc.expired
          ? `<button type="button" class="acct-mini-btn" data-acct-act="expire">Auto-Expire</button>`
          : `<button type="button" class="acct-mini-btn is-primary" data-acct-act="reactivate">Reactivate</button>`}
      </div>
    `;

    card.querySelectorAll('[data-state-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        acc.state = btn.getAttribute('data-state-btn');
        acc.limited = false;
        renderAccountLifecycle();
        renderProviders();
        renderHeadroomLadder();
        dispatchTask();
      });
    });

    card.querySelectorAll('[data-acct-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.getAttribute('data-acct-act');
        if (act === 'rename') {
          acc.name = acc.name.includes('(Renamed)') ? acc.name.replace(' (Renamed)', '') : `${acc.name} (Renamed)`;
        } else if (act === 'signin') {
          acc.pendingSignIn = false;
          acc.state = 'Active';
        } else if (act === 'expire') {
          acc.expired = true;
          acc.pendingSignIn = false;
          acc.state = 'Off';
        } else if (act === 'reactivate') {
          acc.expired = false;
          acc.pendingSignIn = true;
          acc.state = 'Off';
        }
        renderAccountLifecycle();
        renderProviders();
        renderHeadroomLadder();
        dispatchTask();
      });
    });

    accountPolicyGridEl.appendChild(card);
  });
}

function renderProviders() {
  providerPillsEl.innerHTML = '';
  accounts.forEach((acc) => {
    const q = effectiveQuota(acc);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'provider-pill';
    if (acc.limited) btn.classList.add('is-limited');
    else if (acc.state === 'Reserve') btn.classList.add('is-reserve');
    else if (acc.state === 'Off' || acc.expired || acc.pendingSignIn) btn.classList.add('is-off');
    if (!acc.limited && !acc.expired && !acc.pendingSignIn && acc.state !== 'Off' && acc.id === lastChosenAccountId) btn.classList.add('is-chosen');

    const resetTxt = acc.resetInMin > 0 ? ` · ${acc.resetInMin}m` : '';
    const stateLabel = acc.expired ? 'Expired' : acc.pendingSignIn ? 'Sign-In' : acc.limited ? '429 Limited' : acc.state;
    btn.innerHTML = `
      <span class="p-dot" aria-hidden="true"></span>
      <span>${acc.name}</span>
      <span class="p-quota ${q < 15 ? 'is-low' : ''}">${q}%${resetTxt}</span>
      <span class="p-state">${stateLabel}</span>
    `;
    btn.title = 'Click to toggle 429 rate limit or cycle state';
    btn.addEventListener('click', () => {
      if (acc.expired || acc.pendingSignIn) return;
      acc.limited = !acc.limited;
      sim429Toggle.checked = accounts.some((item) => item.limited);
      renderAccountLifecycle();
      renderProviders();
      renderHeadroomLadder();
      dispatchTask();
    });
    providerPillsEl.appendChild(btn);
  });
}

function renderTokenBank() {
  if (!tokenBankGridEl) return;
  const eligible = INNER_TOKEN_BANK.filter((p) => {
    if (p.quarantined) return false;
    if (activeTbProfile === 'light_tools' && !p.tools) return false;
    if (activeTbProfile === 'heavy_code' && !p.heavyOk) return false;
    return true;
  });

  const healthyCount = INNER_TOKEN_BANK.filter((p) => !p.quarantined).length;
  const totalModels = INNER_TOKEN_BANK.reduce((sum, p) => sum + p.models, 0);
  const ratio = healthyCount / INNER_TOKEN_BANK.length;
  const pressure = ratio >= 0.7 ? 'Abundant' : ratio >= 0.4 ? 'Tight' : 'Scarcity';

  if (tbPressureBadgeEl) {
    tbPressureBadgeEl.textContent = `${INNER_TOKEN_BANK.length} providers / ${totalModels} models · ${pressure}`;
    tbPressureBadgeEl.className = pressure === 'Abundant' ? 'result-badge is-ok' : pressure === 'Tight' ? 'result-badge is-warn' : 'result-badge is-bad';
  }
  const topPick = eligible[0] || null;
  if (tbSelectedNoteEl) {
    tbSelectedNoteEl.textContent = topPick
      ? `Selected for ${activeTbProfile}: ${topPick.topModel} (click any card to toggle 6h quarantine)`
      : 'All matching providers quarantined (click any red card to recover)';
  }

  tokenBankGridEl.innerHTML = '';
  INNER_TOKEN_BANK.forEach((p) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tb-card';
    if (p.quarantined) btn.classList.add('is-quarantined');
    else if (topPick && topPick.id === p.id) btn.classList.add('is-selected');
    btn.innerHTML = `
      <div class="tb-card-top">
        <span>${p.name}</span>
        <span>${p.quarantined ? '6h Hold' : `${p.models}m`}</span>
      </div>
      <div class="tb-card-meta">${p.tier} · ${p.tools ? 'Tools' : 'Text'}</div>
    `;
    btn.addEventListener('click', () => {
      p.quarantined = !p.quarantined;
      renderTokenBank();
    });
    tokenBankGridEl.appendChild(btn);
  });
}

function renderHeadroomLadder() {
  if (!ladderGridEl) return;
  const eligible = accounts.filter((a) => !a.expired && !a.pendingSignIn && !a.limited && a.state !== 'Off' && effectiveQuota(a) > 0);
  const maxPoolPct = eligible.length ? Math.round(Math.max(...eligible.map((a) => effectiveQuota(a)))) : 0;
  const tier = maxPoolPct >= 40 ? 'High' : maxPoolPct >= 20 ? 'Moderate' : 'Low';

  if (headroomTierBadgeEl) {
    headroomTierBadgeEl.textContent = `${tier} Headroom (${maxPoolPct}%)`;
    headroomTierBadgeEl.className = tier === 'High' ? 'result-badge is-ok' : tier === 'Moderate' ? 'result-badge is-warn' : 'result-badge is-bad';
  }

  const levels = [
    {
      num: 'Level 1 · Single Fast',
      status: 'Unlocked',
      cls: 'is-unlocked',
      desc: 'Focused lookups and routine edits. Always active even below 20% headroom.'
    },
    {
      num: 'Level 2 · Parallel Swarm',
      status: eligible.length ? 'Unlocked' : 'Queued',
      cls: eligible.length ? 'is-unlocked' : 'is-downgraded',
      desc: '2 to 4 disjoint parallel tracks across healthy cloud and PC nodes.'
    },
    {
      num: 'Level 3 · Mini-Civilization',
      status: maxPoolPct >= 20 ? 'Unlocked (2 rounds)' : 'Auto-Downgraded -> L1',
      cls: maxPoolPct >= 20 ? 'is-unlocked' : 'is-downgraded',
      desc: 'Advocate, Skeptic, Operator, Synthesizer. Requires >=20% active pool headroom.'
    },
    {
      num: 'Level 4 · Deep Solver Swarm',
      status: maxPoolPct >= 40 ? 'Full (2 rounds)' : maxPoolPct >= 20 ? 'Compressed (1 round)' : 'Auto-Downgraded -> L1',
      cls: maxPoolPct >= 40 ? 'is-unlocked' : maxPoolPct >= 20 ? 'is-compressed' : 'is-downgraded',
      desc: 'Independent solvers + adversarial verifier. Full at >=40%, compressed 20-39%, L1 below 20%.'
    }
  ];

  ladderGridEl.innerHTML = levels
    .map((l) => `
      <div class="ladder-card ${l.cls}">
        <div class="ladder-title">${l.num}</div>
        <div class="ladder-meta"><strong>${l.status}</strong></div>
        <div class="ladder-meta">${l.desc}</div>
      </div>
    `)
    .join('');

  if (headroomNoteEl) {
    headroomNoteEl.textContent = tier === 'High'
      ? `Active subscription pools at ${maxPoolPct}% max headroom (>=40%): full Level 4 Deep Solver Swarm unlocked (2 rounds + adversarial verifier).`
      : tier === 'Moderate'
        ? `Active subscription pools at ${maxPoolPct}% max headroom (20-39%): Level 3 active, Level 4 Deep Solver compressed to 1 round.`
        : `Active subscription pools at ${maxPoolPct}% (<20% floor): Level 3 Mini-Civilization and Level 4 Deep Solver automatically downgrade to Level 1 Single Fast.`;
  }
}

function populateOnboardProviders() {
  if (!onboardKindSelect || !onboardProviderSelect) return;
  const kind = onboardKindSelect.value;
  const list = ONBOARD_CATALOG[kind] || [];
  onboardProviderSelect.innerHTML = list
    .map((item) => `<option value="${item.id}">${item.name}</option>`)
    .join('');
}

function renderOnboardStages() {
  if (!onboardStagesEl) return;
  const order = ['cli_check', 'pc_browser', 'waiting_human', 'verified'];
  const activeIdx = order.indexOf(onboardStage);
  onboardStagesEl.querySelectorAll('.onboard-stage').forEach((el) => {
    const st = el.getAttribute('data-stage');
    const idx = order.indexOf(st);
    el.classList.remove('is-done', 'is-waiting', 'is-active');
    if (onboardStage === 'verified') {
      el.classList.add('is-done');
    } else if (onboardStage === 'waiting_human') {
      if (idx < 2) el.classList.add('is-done');
      else if (idx === 2) el.classList.add('is-waiting');
    } else if (activeIdx === idx) {
      el.classList.add('is-active');
    }
  });
}

function commitOnboardedResource({ kind, providerId, providerLabel }) {
  if (kind === 'node') {
    secondarySeq += 1;
    const slotLetter = String.fromCharCode(96 + secondarySeq);
    const id = `cloud-${slotLetter}`;
    if (!nodes.some((n) => n.id === id)) {
      nodes.push({
        id,
        name: `mkm-cloud · ${id}`,
        role: `${providerId} secondary (OFF until switched ON)`,
        color: '#0284c7',
        ram: 18,
        active: 0,
        max: 4,
        localCapable: false,
        permanent: false,
        online: false
      });
      renderNodes();
    }
  } else if (kind === 'agent') {
    const id = `${providerId}-${accounts.length + 1}`;
    accounts.push({
      id,
      provider: providerId === 'antigravity' ? 'gemini' : providerId,
      name: `${providerLabel.split(' ')[0]} #${accounts.length + 1}`,
      family: 'general',
      state: 'Off',
      quotaPct: 100,
      resetInMin: 60,
      limited: false,
      warmReady: false,
      pendingSignIn: true,
      expired: false,
      ends: '2027-06-01'
    });
    renderAccountLifecycle();
    renderProviders();
    renderHeadroomLadder();
  } else if (kind === 'inference') {
    const existing = INNER_TOKEN_BANK.find((p) => p.id === providerId);
    if (existing) existing.quarantined = false;
    renderTokenBank();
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

function dispatchTask() {
  const plan = classifyPrompt(customPromptInput ? customPromptInput.value : '');
  renderLogicInspector(plan);
  renderScenarios();

  const logs = [];
  const workersOut = [];
  lastChosenNodeIds = [];
  lastChosenAccountId = '';

  const pc = nodes.find((n) => n.id === 'mkm-pc');
  const cloudNodes = nodes.filter((n) => n.id !== 'mkm-pc' && n.online);

  if (plan.hadQuoted) {
    logs.push('Gate 1 (Quote Safety): stripped quoted/forwarded text before parsing directives.');
  } else if (plan.directiveParts.length) {
    logs.push(`Gate 1 (Directives): honored explicit ${plan.directiveParts.join(', ')}.`);
  } else {
    logs.push('Gate 1 (Directives): no manual override; full auto-routing active.');
  }

  logs.push(`Gate 2 (Complexity & Lane, 0 ms): ${plan.tier} · ${plan.lane} (${plan.laneCap}; ${plan.tierWhy}).`);

  if (plan.isTier0) {
    decisionBadgeEl.textContent = '0-Token Fast Read';
    decisionBadgeEl.className = 'result-badge is-ok';
    workerCountBadgeEl.textContent = '0 model calls';
    flowRouteBadgeEl.textContent = '0-token deterministic read -> answered in <1 ms (0 tokens)';
    logs.push('Gate 3 (Deterministic Fast-Read): resolved via local readSources (health + queue); skipped model dispatch.');
    decisionLogEl.innerHTML = logs.map((line) => `<li>${line}</li>`).join('');
    workersListEl.innerHTML = `
      <div class="worker-card">
        <div class="worker-top">
          <span>Deterministic Fast-Read Handler</span>
          <span>readSources · 0 Tokens</span>
        </div>
        <div class="worker-meta">Status: ok | 2 active jobs, 0 blocked | answered in <1 ms with 0 LLM tokens</div>
      </div>
    `;
    updateFlowSvg({
      s1Title: 'Fast Read · 0 ms',
      s1Sub: '0 tokens spent',
      s2Title: 'Local readSources',
      s2Sub: 'Bypassed LLM queue',
      s3Title: 'No Account Call',
      s3Sub: 'Quota preserved',
      s4Title: 'Instant Reply',
      s4Sub: '<1 ms deterministic',
      status: 'ok'
    });
    renderNodes();
    renderAccountLifecycle();
    renderProviders();
    renderHeadroomLadder();
    return;
  }

  let targetNodes = [];
  let blockedReason = '';

  if (plan.locality === 'pc-only') {
    if (plan.pcOffline) {
      blockedReason = 'mkm-pc is asleep/offline. PC-required task queued safely for PC wake (never leaks to mkm-cloud).';
      logs.push(`Gate 3 (Offline PC Queue): ${blockedReason}`);
    } else if (pc.ram > 85) {
      blockedReason = `mkm-pc RAM is ${pc.ram}% (>85%). PC-pinned task stays queued locally and never leaks to cloud.`;
      logs.push(`Gate 3 (Locality): ${blockedReason}`);
    } else {
      targetNodes = [pc];
      logs.push(`Gate 3 (Locality): pinned to mkm-pc (${plan.localityWhy}; RAM ${pc.ram}%).`);
    }
  } else if (plan.locality === 'parallel') {
    const pool = [...cloudNodes, ...(plan.pcOffline ? [] : [pc])].filter((n) => n.online && n.ram <= 85);
    if (pool.length === 0) {
      blockedReason = 'All online nodes exceed 85% RAM cap. Parallel batch held safely.';
      logs.push(`Gate 3 (RAM Gate): ${blockedReason}`);
    } else {
      targetNodes = pool;
      logs.push(`Gate 3 (Worktrees & Scopes): verified disjoint write scopes; dispatching ${plan.workers.length} isolated depth-1 workers across ${pool.map((n) => n.name).join(', ')}.`);
    }
  } else {
    const order = [...cloudNodes, ...(plan.pcOffline ? [] : [pc])];
    const healthy = order.find((n) => n.online && n.ram <= 85);
    if (!healthy) {
      blockedReason = 'All online nodes exceed 85% RAM cap. Task held in queue.';
      logs.push(`Gate 3 (RAM Gate): ${blockedReason}`);
    } else {
      if (order[0] && order[0].ram > 85) {
        logs.push(`Gate 3 (RAM Overflow): ${order[0].name} at ${order[0].ram}% -> overflowed to ${healthy.name} (${healthy.ram}%).`);
      } else {
        logs.push(`Gate 3 (Host): auto-selected ${healthy.name} (RAM ${healthy.ram}%, ${healthy.active}/${healthy.max} slots).`);
      }
      targetNodes = [healthy];
    }
  }

  const { chosen, skipped, tieReason } = selectAccount(plan.preferredProviders, plan.namedEngine);
  if (skipped.length > 0) {
    logs.push(`Gate 4 (Account Lifecycle & 429): skipped ${skipped.join(', ')}.`);
  }
  if (chosen) {
    const warmLabel = chosen.warmReady ? 'reused shared warm worker (0s cold start)' : 'cold-started fresh worker';
    logs.push(`Gate 4 (Selected Account): ${chosen.name} (${tieReason}): ${warmLabel}.`);
    if (accountPickBadgeEl) accountPickBadgeEl.textContent = `Selected: ${chosen.name}`;
  } else if (accountPickBadgeEl) {
    accountPickBadgeEl.textContent = 'No Active Account';
  }

  if (!chosen && !blockedReason) {
    blockedReason = 'No eligible Active or Reserve accounts available (all Off, Expired, Pending Sign-In, or 429 limited).';
    logs.push(blockedReason);
  }

  if (blockedReason) {
    decisionBadgeEl.textContent = 'Queued / Held';
    decisionBadgeEl.className = 'result-badge is-bad';
    workerCountBadgeEl.textContent = '0 running';
    flowRouteBadgeEl.textContent = 'Held at safety gate';
    workersOut.push({
      title: plan.title,
      node: 'Gate Held',
      provider: chosen ? chosen.name : 'None',
      blocked: true,
      detail: blockedReason
    });
    updateFlowSvg({
      s1Title: `${plan.tier} · 0 ms`,
      s1Sub: plan.capability,
      s2Title: pc.ram > 85 ? 'RAM > 85% Cap' : 'Node Gate',
      s2Sub: blockedReason.slice(0, 24),
      s3Title: chosen ? chosen.name : 'No Active Acct',
      s3Sub: skipped.length ? `Skipped ${skipped.length}` : 'Off / 429',
      s4Title: 'Held Safely',
      s4Sub: '0 tokens spent',
      status: 'blocked'
    });
  } else {
    lastChosenNodeIds = targetNodes.map((n) => n.id);
    lastChosenAccountId = chosen.id;
    const q = effectiveQuota(chosen);
    const isWarm = chosen.warmReady;

    plan.workers.forEach((wTitle, idx) => {
      const assignedNode = targetNodes[idx % targetNodes.length];
      const sec = isWarm ? (1 + idx) : (3 + idx);
      workersOut.push({
        title: wTitle,
        node: assignedNode.name,
        provider: chosen.name,
        blocked: false,
        detail: `Completed in ${sec}s on ${assignedNode.name} via ${chosen.name} (${isWarm ? 'warm worker reused' : 'cold start'} · ${chosen.state} · ${q}% quota)`
      });
    });

    const hasFailoverOrOverflow = skipped.length > 0 || nodes.some((n) => n.online && n.ram > 85) || chosen.state === 'Reserve';
    decisionBadgeEl.textContent = hasFailoverOrOverflow ? 'Policy-Routed + Failover' : `Auto-Routed (${plan.tier})`;
    decisionBadgeEl.className = hasFailoverOrOverflow ? 'result-badge is-warn' : 'result-badge is-ok';
    workerCountBadgeEl.textContent = `${workersOut.length} completed`;
    flowRouteBadgeEl.textContent = `${plan.tier} -> ${targetNodes.map((n) => n.name).join(' + ')} via ${chosen.name}`;

    updateFlowSvg({
      s1Title: `${plan.tier} · 0 ms`,
      s1Sub: plan.namedEngine ? `override: ${plan.namedEngine}` : plan.capability,
      s2Title: targetNodes.length > 1 ? `${targetNodes.length} Nodes` : targetNodes[0].name,
      s2Sub: targetNodes.map((n) => `${n.ram}%`).join(' / ') + ' RAM',
      s3Title: chosen.name,
      s3Sub: `${chosen.state} · ${q}% (${chosen.resetInMin}m)`,
      s4Title: `${workersOut.length} Done`,
      s4Sub: isWarm ? 'Warm pool reused' : 'Cold start',
      status: hasFailoverOrOverflow ? 'warn' : 'ok'
    });
  }

  decisionLogEl.innerHTML = logs.map((line) => `<li>${line}</li>`).join('');
  workersListEl.innerHTML = workersOut
    .map(
      (w) => `
      <div class="worker-card ${w.blocked ? 'is-blocked' : ''}">
        <div class="worker-top">
          <span>${w.title}</span>
          <span>${w.node}</span>
        </div>
        <div class="worker-meta">${w.detail}</div>
      </div>
    `
    )
    .join('');

  renderNodes();
  renderAccountLifecycle();
  renderProviders();
  renderHeadroomLadder();
}

// Wire layer "+ Add" buttons to scroll/focus the onboarding panel
document.querySelectorAll('[data-onboard-kind]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const kind = btn.getAttribute('data-onboard-kind');
    if (onboardKindSelect) {
      onboardKindSelect.value = kind;
      populateOnboardProviders();
    }
    const panel = document.getElementById('onboard-panel');
    if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
});

// Wire Auto | Manual onboarding mode toggle
document.querySelectorAll('[data-onboard-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    onboardMode = btn.getAttribute('data-onboard-mode');
    document.querySelectorAll('[data-onboard-mode]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-onboard-mode') === onboardMode);
    });
    if (onboardStartBtn) {
      onboardStartBtn.textContent = onboardMode === 'auto' ? 'Run Auto Onboarding' : 'Verify & Save (Manual)';
    }
    if (onboardStatusLine) {
      onboardStatusLine.textContent = onboardMode === 'auto'
        ? 'Auto mode: runs Tier 1 CLI check -> Tier 2 silent mkm-pc browser -> pauses only on real OTP/KYC gates with auto-resume.'
        : 'Manual mode: verifies a provided secret reference directly without browser automation (nodes register OFF at $0/hr).';
    }
  });
});

if (onboardKindSelect) {
  onboardKindSelect.addEventListener('change', populateOnboardProviders);
}

if (onboardStartBtn) {
  onboardStartBtn.addEventListener('click', () => {
    const kind = onboardKindSelect ? onboardKindSelect.value : 'node';
    const providerId = onboardProviderSelect ? onboardProviderSelect.value : 'hetzner';
    const providerLabel = onboardProviderSelect ? onboardProviderSelect.options[onboardProviderSelect.selectedIndex].text : providerId;

    if (onboardMode === 'manual') {
      onboardStage = 'verified';
      pendingOnboard = null;
      if (onboardResumeBtn) onboardResumeBtn.hidden = true;
      commitOnboardedResource({ kind, providerId, providerLabel });
      renderOnboardStages();
      if (onboardStatusLine) {
        onboardStatusLine.textContent = `Manual verified: ${providerLabel} stored via secret reference (${kind === 'node' ? 'registered OFF at $0/hr' : kind === 'agent' ? 'entered Pending Sign-In' : 'active in Inner Token Bank'}).`;
      }
      return;
    }

    // Auto mode: Tier 1 CLI -> Tier 2 PC Browser -> Tier 3 Waiting OTP/Done pause
    onboardStage = 'waiting_human';
    pendingOnboard = { kind, providerId, providerLabel };
    renderOnboardStages();
    if (onboardResumeBtn) onboardResumeBtn.hidden = false;
    if (onboardStatusLine) {
      onboardStatusLine.textContent = `Auto paused at Tier 3 (2FA/OTP gate) after Tier 1 CLI check + Tier 2 silent mkm-pc browser for ${providerLabel}. Click "Send OTP / Tap Done (Auto-Resume)" to finish without copy-pasting keys.`;
    }
  });
}

if (onboardResumeBtn) {
  onboardResumeBtn.addEventListener('click', () => {
    if (!pendingOnboard) return;
    const item = pendingOnboard;
    pendingOnboard = null;
    onboardStage = 'verified';
    onboardResumeBtn.hidden = true;
    commitOnboardedResource(item);
    renderOnboardStages();
    if (onboardStatusLine) {
      onboardStatusLine.textContent = `Waiting OTP/Done received (redacted, never saved to disk) -> PC browser auto-resumed and verified ${item.providerLabel}.`;
    }
  });
}

if (tbProfilePillsEl) {
  tbProfilePillsEl.querySelectorAll('[data-tb-profile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTbProfile = btn.getAttribute('data-tb-profile');
      tbProfilePillsEl.querySelectorAll('[data-tb-profile]').forEach((b) => {
        b.classList.toggle('is-active', b.getAttribute('data-tb-profile') === activeTbProfile);
      });
      renderTokenBank();
    });
  });
}

if (sim429Toggle) {
  sim429Toggle.addEventListener('change', () => {
    const codex = accounts.find((p) => p.id === 'codex-a');
    if (codex) codex.limited = sim429Toggle.checked;
    renderAccountLifecycle();
    renderProviders();
    renderHeadroomLadder();
    dispatchTask();
  });
}

if (lowQuotaToggle) {
  lowQuotaToggle.addEventListener('change', () => {
    renderAccountLifecycle();
    renderProviders();
    renderHeadroomLadder();
    dispatchTask();
  });
}

dispatchBtn.addEventListener('click', dispatchTask);
if (customPromptInput) {
  customPromptInput.addEventListener('input', () => {
    const plan = classifyPrompt(customPromptInput.value);
    renderLogicInspector(plan);
    renderScenarios();
  });
  customPromptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      dispatchTask();
    }
  });
}

if (attachToggle) attachToggle.addEventListener('change', dispatchTask);
if (pcOfflineToggle) pcOfflineToggle.addEventListener('change', dispatchTask);

const runTrailAuditBtn = document.getElementById('run-trail-audit-btn');
const trailAuditBadge = document.getElementById('trail-audit-badge');
const trailAuditOutput = document.getElementById('trail-audit-output');

function runTrailAuditDemo() {
  if (!trailAuditOutput || !trailAuditBadge) return;
  const findings = [
    {
      pattern: 'billing :: exported monthly invoice totals',
      count: 4,
      action: 'Promote to 0-token readSource or Tier-1 local model'
    },
    {
      pattern: 'ops :: checked weekly backup heartbeat',
      count: 3,
      action: 'Promote to 0-token readSource or Tier-1 local model'
    },
    {
      pattern: 'queue :: high server load holds (cap 10)',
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

populateOnboardProviders();
renderOnboardStages();
renderTokenBank();
renderScenarios();
dispatchTask();
