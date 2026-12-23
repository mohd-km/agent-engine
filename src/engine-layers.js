import { assertMutable, ownerLocked } from './account-policy.js';
const PRIMARY_CLOUD_ID = 'cloud-a';
const PRIMARY_PC_ID = 'pc-a';
const NODE_ID = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const HOST = /^(?:[a-zA-Z0-9][a-zA-Z0-9.-]*|\[[a-fA-F0-9:.]+\]|[a-fA-F0-9]*:[a-fA-F0-9:.]+)$/;

export function validateNodeSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Node spec must be an object');
  const { id, kind = raw.role === 'desktop' ? 'pc' : 'cloud',
    role = kind === 'cloud' ? 'server' : 'desktop', url, host, ssh, concurrency = 1 } = raw;
  if (typeof id !== 'string' || !NODE_ID.test(id)) throw new Error('Invalid node id');
  if (!['local', 'pc', 'cloud'].includes(kind) || role !== (kind === 'cloud' ? 'server' : 'desktop')) {
    throw new Error('Invalid node role or kind');
  }
  if (host !== undefined && (typeof host !== 'string' || !HOST.test(host))) throw new Error('Invalid node host');
  const validPort = value => Number.isInteger(value) && value >= 1 && value <= 65535;
  if (ssh !== undefined && (!ssh || typeof ssh !== 'object' || Array.isArray(ssh) ||
      Object.keys(ssh).some(field => !['host', 'user', 'port'].includes(field)) ||
      (ssh.host !== undefined && (typeof ssh.host !== 'string' || !HOST.test(ssh.host))) ||
      (ssh.user !== undefined && (typeof ssh.user !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(ssh.user))) ||
      (ssh.port !== undefined && !validPort(ssh.port)))) throw new Error('Invalid SSH metadata');
  if (url !== undefined || kind !== 'local') {
    let endpoint;
    try { endpoint = new URL(url); } catch { throw new Error('Invalid worker URL'); }
    if (typeof url !== 'string' || !['https:', 'http:'].includes(endpoint.protocol) || endpoint.username ||
        endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/' || kind === 'local') {
      throw new Error('Invalid worker URL');
    }
  }
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('Invalid node concurrency');
  for (const field of ['ramGb', 'diskGb', 'ramBytes', 'diskBytes', 'heavyLoadCap', 'lightLoadCap']) {
    if (raw[field] !== undefined && (!Number.isFinite(raw[field]) || raw[field] < 0)) throw new Error(`Invalid node ${field}`);
  }
  if (raw.tags !== undefined && (!Array.isArray(raw.tags) || !raw.tags.every(tag => typeof tag === 'string' && tag.trim()))) {
    throw new Error('Invalid node tags');
  }
  if (raw.tokenEnv !== undefined && (typeof raw.tokenEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw.tokenEnv))) {
    throw new Error('Invalid worker token environment variable');
  }
  if (raw.workspace !== undefined && (typeof raw.workspace !== 'string' || !raw.workspace.trim() || raw.workspace.includes('\0'))) {
    throw new Error('Invalid node workspace');
  }
  return { ...raw, id, kind, role, concurrency };
}

const VALID_ACCOUNT_STATES = new Set(['active', 'reserve', 'off', 'locked']);
const VALID_LAYERS = Object.freeze(['NODES', 'AGENTS', 'INFERENCE']);

export const ENGINE_LAYERS = VALID_LAYERS;
export const PRIMARY_NODE_IDS = Object.freeze({
  cloud: PRIMARY_CLOUD_ID,
  pc: PRIMARY_PC_ID,
});

export function formatCloudSlot(seq) {
  const n = Math.max(1, Math.round(Number(seq) || 1));
  if (n >= 1 && n <= 26) return `cloud-${String.fromCharCode(96 + n)}`;
  return `cloud-${n}`;
}

export function formatPcSlot(seq) {
  const n = Math.max(1, Math.round(Number(seq) || 1));
  if (n >= 1 && n <= 26) return `pc-${String.fromCharCode(96 + n)}`;
  return `pc-${n}`;
}

/**
 * Permanent primary node naming:
 * - Built-in primary nodes stay `cloud-a` and `pc-a`.
 * - Additional secondary slots append `cloud-b`, `cloud-c`, ... or `pc-b`, `pc-c`, ...
 */
export function formatNodeDisplayName(node, { multiCloud = false, multiPc = false } = {}) {
  const id = String(node?.id || '').toLowerCase();
  const role = String(node?.role || (id === PRIMARY_PC_ID || node?.kind === 'pc' ? 'desktop' : 'server')).toLowerCase();
  const seq = Math.max(1, Math.round(Number(node?.seq) || 1));
  if (id === PRIMARY_CLOUD_ID) return PRIMARY_CLOUD_ID;
  if (id === PRIMARY_PC_ID) return PRIMARY_PC_ID;
  if (role === 'desktop' || node?.kind === 'pc') {
    return multiPc || seq > 1 ? `${PRIMARY_PC_ID} · ${formatPcSlot(seq)}` : PRIMARY_PC_ID;
  }
  return multiCloud || seq > 1 ? `${PRIMARY_CLOUD_ID} · ${formatCloudSlot(seq)}` : PRIMARY_CLOUD_ID;
}

export function isPrimaryNode(id) {
  const key = String(id || '').trim().toLowerCase();
  return key === PRIMARY_CLOUD_ID || key === PRIMARY_PC_ID;
}

export function createNodeRegistry(initialNodes = [], { demo = true } = {}) {
  const map = new Map();
  const specs = new Map();

  function upsert(raw) {
    const id = String(raw?.id || '').trim().toLowerCase();
    if (!id) throw new Error('Node id is required');
    const prev = map.get(id) || {};
    const role = raw.role ?? prev.role ?? (id === PRIMARY_PC_ID || raw.kind === 'pc' ? 'desktop' : 'server');
    const record = {
      id,
      role,
      kind: raw.kind ?? prev.kind ?? (role === 'desktop' ? 'pc' : 'cloud'),
      provider: raw.provider || prev.provider || (role === 'desktop' ? 'pc' : 'cloud'),
      seq: Number.isFinite(raw.seq) ? raw.seq : (prev.seq ?? (isPrimaryNode(id) ? 1 : map.size + 1)),
      permanent: isPrimaryNode(id),
      online: Boolean(raw.online ?? prev.online ?? false),
      status: raw.status || prev.status || (raw.online ? 'on' : 'off'),
      autoIdleMinutes: Number.isFinite(raw.autoIdleMinutes) ? raw.autoIdleMinutes : (prev.autoIdleMinutes ?? 30),
      bootstrapPhase: raw.bootstrapPhase ?? prev.bootstrapPhase ?? null,
      ramPct: Number.isFinite(raw.ramPct) ? raw.ramPct : (prev.ramPct ?? 0),
      activeJobs: Number.isFinite(raw.activeJobs) ? raw.activeJobs : (prev.activeJobs ?? 0),
      maxJobs: Number.isFinite(raw.maxJobs) ? raw.maxJobs : (prev.maxJobs ?? (role === 'desktop' ? 2 : 4)),
    };
    map.set(id, record);
    return withDisplayNames().find(item => item.id === id);
  }

  function withDisplayNames() {
    const all = Array.from(map.values());
    const multiCloud = all.filter(n => n.role !== 'desktop').length > 1;
    const multiPc = all.filter(n => n.role === 'desktop').length > 1;
    return all.map(node => ({
      ...node,
      displayName: formatNodeDisplayName(node, { multiCloud, multiPc }),
    }));
  }

  // Always seed permanent primary nodes unless explicitly provided in initialNodes
  if (demo) {
    upsert({ id: PRIMARY_CLOUD_ID, role: 'server', provider: 'cloud', seq: 1, online: true, status: 'on' });
    upsert({ id: PRIMARY_PC_ID, role: 'desktop', provider: 'pc', seq: 1, online: true, status: 'on' });
    for (const node of initialNodes) upsert(node);
  } else {
    for (const node of initialNodes) add(node);
  }

  function add(raw) {
    const node = validateNodeSpec(raw);
    if (specs.has(node.id) || map.has(node.id)) throw new Error(`Duplicate node: ${node.id}`);
    specs.set(node.id, node);
    return node;
  }

  return {
    add,
    edit(id, patch) {
      if (!specs.has(id)) throw new Error(`Unknown node: ${id}`);
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || (patch.id !== undefined && patch.id !== id)) {
        throw new Error('Node edits cannot change the id');
      }
      const node = validateNodeSpec({ ...specs.get(id), ...patch, id });
      specs.set(id, node);
      return node;
    },
    list() {
      return [...withDisplayNames(), ...specs.values()];
    },
    get(id) {
      return specs.get(id) ?? withDisplayNames().find(node => node.id === String(id || '').toLowerCase()) ?? null;
    },
    addSecondary({ id, provider = 'cloud', role = 'server', autoIdleMinutes = 30 } = {}) {
      const existing = Array.from(map.values()).filter(n => (role === 'desktop' ? n.role === 'desktop' : n.role !== 'desktop'));
      const seq = existing.reduce((max, n) => Math.max(max, Number(n.seq) || 1), 1) + 1;
      const slot = role === 'desktop' ? formatPcSlot(seq) : formatCloudSlot(seq);
      const nodeId = String(id || slot).trim().toLowerCase();
      if (isPrimaryNode(nodeId)) throw new Error(`Cannot overwrite primary node ${nodeId}`);
      // Newly added secondary cloud nodes always register OFF ($0/hr spend until explicitly started).
      return upsert({
        id: nodeId,
        role,
        provider,
        seq,
        online: false,
        status: 'off',
        autoIdleMinutes,
      });
    },
    setNodeState(id, { online, status, bootstrapPhase = null } = {}) {
      const key = String(id || '').toLowerCase();
      if (!map.has(key)) throw new Error(`Unknown node: ${key}`);
      return upsert({ id: key, online: Boolean(online), status: status || (online ? 'on' : 'off'), bootstrapPhase });
    },
    async bootstrap(id, start) {
      this.setNodeState(id, { online: false, status: 'starting' });
      try {
        await start(id);
        return this.setNodeState(id, { online: true, status: 'on' });
      } catch (error) {
        this.setNodeState(id, { online: false, status: 'failed' });
        throw error;
      }
    },
    async stop(id, shutdown) {
      const node = this.get(id);
      if (!node || isPrimaryNode(id) || !['on', 'failed'].includes(node.status)) throw new Error('Node cannot be stopped');
      await shutdown(id);
      return this.setNodeState(id, { online: false, status: 'off' });
    },
    togglePcBackup(enable) {
      const cloud = map.get(PRIMARY_CLOUD_ID);
      if (enable && cloud?.online) {
        return {
          ok: false,
          reason: 'Refused: cloud-a is online. PC backup only activates when cloud-a is unreachable.',
        };
      }
      const pc = upsert({
        id: PRIMARY_PC_ID,
        online: true,
        status: enable ? 'backup_active' : 'on',
      });
      return { ok: true, pcBackupActive: Boolean(enable), node: pc };
    },
    remove(id) {
      const key = String(id || '').toLowerCase();
      if (isPrimaryNode(key)) throw new Error(`Cannot remove permanent primary node ${key}`);
      const existing = map.get(key) ?? specs.get(key);
      if (!existing) return false;
      if (existing.online || existing.status === 'on') {
        throw new Error(`Switch ${key} OFF before removing it`);
      }
      return map.delete(key) || specs.delete(key);
    },
  };
}

export function isAccountExpired(account, now = Date.now()) {
  if (!account) return false;
  if (account.expired) return true;
  if (!account.ends) return false;
  const endsMs = typeof account.ends === 'number' ? account.ends : Date.parse(account.ends);
  return Number.isFinite(endsMs) && now >= endsMs;
}

export function createAccountLifecycle(initialAccounts = []) {
  const accounts = new Map();

  function normalize(raw, now = Date.now()) {
    const id = String(raw?.id || '').trim();
    if (!id) throw new Error('Account id is required');
    const targetState = String(raw.targetState || raw.state || 'active').toLowerCase();
    if (!VALID_ACCOUNT_STATES.has(targetState)) throw new Error(`Invalid state for account ${id}`);
    const expired = isAccountExpired(raw, now);
    const pendingSignIn = Boolean(raw.pendingSignIn) && !expired;
    const effectiveState = ownerLocked(raw) || raw.subscription_status === 'dormant' || expired || pendingSignIn ? 'locked' : (targetState === 'off' ? 'locked' : targetState);
    return {
      id,
      displayName: String(raw.displayName || raw.name || id).trim(),
      provider: String(raw.provider || 'custom').toLowerCase(),
      family: raw.family || 'general',
      owner_locked: ownerLocked(raw),
      subscription_policy: raw.subscription_policy,
      subscription_status: raw.subscription_status,
      state: effectiveState,
      targetState: targetState === 'off' ? 'locked' : targetState,
      pendingSignIn,
      expired,
      ends: raw.ends || null,
      signedInAt: raw.signedInAt || null,
      quotaPct: Number.isFinite(raw.quotaPct) ? raw.quotaPct : null,
      resetInMin: Number.isFinite(raw.resetInMin) ? raw.resetInMin : null,
    };
  }

  for (const acc of initialAccounts) {
    const norm = normalize(acc);
    accounts.set(norm.id, norm);
  }

  return {
    list({ now = Date.now() } = {}) {
      const out = [];
      for (const [id, acc] of accounts.entries()) {
        const refreshed = normalize(acc, now);
        accounts.set(id, refreshed);
        out.push({ ...refreshed });
      }
      return out;
    },
    add({ id, displayName, provider = 'custom', family = 'general', state = 'active', ends = null, ...policy } = {}, { now = Date.now() } = {}) {
      if (!id || accounts.has(id)) throw new Error(`Account id is missing or already exists: ${id}`);
      assertMutable(policy);
      const record = normalize({
        subscription_policy: policy.subscription_policy,
        id,
        displayName: displayName || id,
        provider,
        family,
        targetState: state,
        state: 'locked',
        pendingSignIn: true,
        ends,
      }, now);
      accounts.set(record.id, record);
      return { ...record };
    },
    rename(id, displayName) {
      const existing = accounts.get(id);
      assertMutable(existing);
      if (!existing) throw new Error(`Unknown account: ${id}`);
      const nextName = String(displayName || '').trim();
      if (!nextName) throw new Error('Display name cannot be empty');
      const updated = { ...existing, displayName: nextName };
      accounts.set(id, updated);
      return { ...updated };
    },
    completeSignIn(id, { now = Date.now() } = {}) {
      const existing = accounts.get(id);
      assertMutable(existing);
      if (!existing) throw new Error(`Unknown account: ${id}`);
      if (isAccountExpired(existing, now)) {
        throw new Error(`Account ${id} is expired; reactivate with a new end date first`);
      }
      const updated = normalize({
        ...existing,
        pendingSignIn: false,
        state: existing.targetState || 'active',
        signedInAt: now,
      }, now);
      accounts.set(id, updated);
      return { ...updated };
    },
    setState(id, state, { now = Date.now() } = {}) {
      const existing = accounts.get(id);
      assertMutable(existing);
      if (!existing) throw new Error(`Unknown account: ${id}`);
      if (isAccountExpired(existing, now)) throw new Error(`Cannot change state of expired account ${id}`);
      const updated = normalize({ ...existing, state, targetState: state }, now);
      accounts.set(id, updated);
      return { ...updated };
    },
    expire(id, { reason = 'Expired', now = Date.now() } = {}) {
      const existing = accounts.get(id);
      assertMutable(existing);
      if (!existing) throw new Error(`Unknown account: ${id}`);
      const updated = {
        ...existing,
        expired: true,
        pendingSignIn: false,
        state: 'locked',
        expiredReason: reason,
        expiredAt: now,
      };
      accounts.set(id, updated);
      return { ...updated };
    },
    reactivate(id, { displayName, state = 'active', ends = null, now = Date.now() } = {}) {
      const existing = accounts.get(id);
      assertMutable(existing);
      if (!existing) throw new Error(`Unknown account: ${id}`);
      const updated = normalize({
        ...existing,
        displayName: displayName || existing.displayName,
        expired: false,
        expiredReason: null,
        pendingSignIn: true,
        targetState: state,
        state: 'locked',
        ends,
      }, now);
      accounts.set(id, updated);
      return { ...updated };
    },
    setAccountState(id, state) { return this.setState(id, state); },
    expireAccount(id, options) { return this.expire(id, options); },
    reactivateAccount(id, options) { return this.reactivate(id, options); },
    updateAccountMeta(id, { displayName, ends } = {}) {
      const existing = accounts.get(id);
      if (!existing) throw new Error("Unknown account");
      assertMutable(existing);
      const next = normalize({ ...existing, displayName: displayName ?? existing.displayName, ends: ends === undefined ? existing.ends : ends });
      accounts.set(id, next);
      return { ...next };
    },
    checkAutoExpiry(now = Date.now()) {
      const newlyExpired = [];
      for (const [id, acc] of accounts.entries()) {
        if (!ownerLocked(acc) && !acc.expired && isAccountExpired(acc, now)) {
          const updated = {
            ...acc,
            expired: true,
            pendingSignIn: false,
            state: 'locked',
            expiredReason: 'Plan end date reached',
            expiredAt: now,
          };
          accounts.set(id, updated);
          newlyExpired.push({ ...updated });
        }
      }
      return newlyExpired;
    },
  };
}

export function createEngineSnapshot({ nodes = [], agents = [], inference = [], headroom = null } = {}) {
  return {
    layers: {
      NODES: nodes,
      AGENTS: agents,
      INFERENCE: inference,
    },
    counts: {
      nodes: nodes.length,
      onlineNodes: nodes.filter(n => n.online).length,
      agents: agents.length,
      activeAgents: agents.filter(a => a.state === 'active' && !a.expired && !a.pendingSignIn).length,
      inferenceProviders: inference.length,
    },
    headroom,
  };
}
