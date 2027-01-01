import { readFileSync } from 'node:fs';

/**
 * Per-project autonomy gate. Every project starts as `manual`. Background work for a
 * manual project is refused unless the owner approved that one dispatch. Only a project
 * set to `autonomy: auto` can be dispatched in the background without asking.
 */
export const AUTONOMY_MODES = Object.freeze(['manual', 'auto']);
export const DEFAULT_AUTONOMY = 'manual';

/** Read `{ projects: { slug: { autonomy } } }` from a JSON file. A missing file means every project is manual. */
export function loadProjectPolicies(file) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data && typeof data.projects === 'object' ? data.projects : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

/** The autonomy of one project. Unknown projects and unknown values fall back to manual. */
export function projectAutonomy(projects = {}, slug) {
  const value = slug ? projects?.[slug]?.autonomy : undefined;
  return AUTONOMY_MODES.includes(value) ? value : DEFAULT_AUTONOMY;
}

/**
 * Decide whether a dispatch may start.
 * Foreground work (the owner is watching) always runs. Background work needs `auto`
 * or an explicit approval reference for this one dispatch.
 */
export function checkDispatch({ project, background = true, projects = {}, approval } = {}) {
  const autonomy = projectAutonomy(projects, project);
  if (!background) return { allowed: true, autonomy, reason: 'foreground work' };
  if (autonomy === 'auto') return { allowed: true, autonomy, reason: 'project opted into background work' };
  if (typeof approval === 'string' && approval.trim()) {
    return { allowed: true, autonomy, reason: `approved once (${approval.trim().slice(0, 60)})` };
  }
  return {
    allowed: false,
    autonomy,
    code: 'AUTONOMY_MANUAL',
    reason: `${project ? `Project ${project}` : 'Work with no project'} is manual. Set autonomy: auto or approve this dispatch.`,
  };
}

/** Throwing form of `checkDispatch`, for dispatch paths that must stop. */
export function assertDispatchAllowed(options) {
  const verdict = checkDispatch(options);
  if (!verdict.allowed) {
    const error = new Error(verdict.reason);
    error.code = verdict.code;
    throw error;
  }
  return verdict;
}
