/** SiteTalent-only delegation. Never used by native LMS role middleware. */
const ID = /^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/;
export const validAccountAdminId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);
export const activeProfile = (profile: Record<string, unknown> | undefined): profile is Record<string, unknown> =>
  !!profile && profile.isActive === true && profile.isDeleted !== true;
export const scopedRole = (role: unknown) => role === 'AM' || role === 'FM';
export const activeProject = (project: Record<string, unknown> | undefined) =>
  !!project && project.isDeleted !== true && (project.status === 'กำลังดำเนินการอยู่' || project.status === 'active');
const ids = (raw: string | undefined) => (raw ?? '').split(',').map(x => x.trim()).filter(validAccountAdminId);

export function accountAdminScope(uid: string, profile: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv) {
  return activeProfile(profile) && profile.roleId === 'MD' && ids(env.LMS_SITETALENT_OWNER_UIDS).includes(uid) &&
    ids(env.LMS_SITETALENT_ACCOUNT_ADMIN_UIDS).includes(uid)
    ? new Set(ids(env.LMS_SITETALENT_OWNER_PROJECT_IDS))
    : new Set<string>();
}

export function accountAdminProjectIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > 40 || !raw.every(validAccountAdminId)) return null;
  return [...new Set(raw)];
}

export function mergeAccountAdminGrants(profile: Record<string, unknown> | undefined, additions: string[]) {
  if (!activeProfile(profile) || !scopedRole(profile.roleId)) return null;
  const current = profile.projectLocationIds;
  if (!Array.isArray(current) || current.length > 100 || !current.every(validAccountAdminId)) return null;
  // Legacy assignment fields may affect native LMS reads; require reconciliation rather than overwrite.
  for (const key of ['projectLocation','ProjectLocationIds','projectIds','projectId']) {
    const value = profile[key];
    if (value === undefined || value === null || value === '') continue;
    return null;
  }
  const added = [...new Set(additions)].filter(id => !current.includes(id));
  const next = [...current, ...added];
  return next.length <= 100 ? { next, added } : null;
}
