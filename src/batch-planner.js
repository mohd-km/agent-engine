import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

function scopeKey(scope) {
  if (typeof scope !== 'string' || !scope.trim()) throw new Error('Each write task needs a write scope');
  const value = scope.trim().replaceAll('\\', '/').toLowerCase();
  if (value.includes('\0') || /[*?\[\]{}]/.test(value) || /^(?:\/|[a-z]:)/.test(value)) throw new Error('Write scopes must be concrete paths');
  const parts = value.split('/');
  if (parts.includes('..')) throw new Error('Write scopes cannot traverse parent directories');
  return path.posix.normalize(value).replace(/\/$/, '');
}

function overlaps(a, b) {
  return a === b || a === '.' || b === '.' ||
    a.startsWith(b + '/') || b.startsWith(a + '/');
}

export function planBatch(tasks, { activeScopes = [], repository, worktreeRoot, base = 'HEAD' } = {}) {
  if (!Array.isArray(tasks) || !tasks.length) throw new Error('Expected a non-empty task array');
  const ids = new Set();
  const scopes = activeScopes.map(scopeKey);
  const plans = tasks.map(task => {
    if (typeof task.id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(task.id) ||
        ids.has(task.id.toLowerCase())) throw new Error('Tasks need distinct, safe IDs');
    ids.add(task.id.toLowerCase());
    const write = !task.readOnly && (task.scope !== undefined || task.function === 'engineering' || repository);
    if (!write) return { task };
    const scope = scopeKey(task.scope);
    if (scopes.some(active => overlaps(scope, active))) throw new Error('Overlapping write scope: ' + scope);
    if (scopes.some(active => active.startsWith('repo:') !== scope.startsWith('repo:'))) {
      throw new Error('Use one write scope convention across active writers');
    }
    scopes.push(scope);
    return { task, scope };
  });
  const writers = plans.filter(plan => plan.scope);
  if (!writers.length) return plans;
  if (!repository || !worktreeRoot) throw new Error('Write tasks need a repository and an existing worktree root');

  const checkout = realpathSync.native(repository);
  const root = realpathSync.native(worktreeRoot);
  const relative = path.relative(checkout, root);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
    throw new Error('Worktree root must be outside the source checkout');
  }
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim();
  if (realpathSync.native(git('rev-parse', '--show-toplevel')) !== checkout) throw new Error('Repository must be a Git checkout root');
  const commit = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}');
  for (const plan of writers) {
    const destination = path.join(root, 'batch-' + plan.task.id.toLowerCase());
    if (lstatSync(destination, { throwIfNoEntry: false })) {
      throw new Error('Worktree destination already exists: ' + destination);
    }
    plan.worktree = {
      path: destination,
      commit,
      args: ['-C', checkout, 'worktree', 'add', '--detach', destination, commit],
    };
  }
  return plans;
}
