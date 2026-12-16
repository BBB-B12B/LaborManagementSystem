type Actor = { uid: string; roleId: string };
const boundedId = /^[A-Za-z0-9_-]{1,128}$/;

export function workspaceReadScope(value = process.env.LMS_SITETALENT_WORKSPACE_READ_SCOPE, now = Date.now()) {
  const parts = value && value.length <= 320 ? value.split('|') : [];
  const [uid, projectId, until] = parts;
  if (parts.length !== 3 || !boundedId.test(uid) || !boundedId.test(projectId) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(until)) return null;
  const expires = Date.parse(until);
  if (!Number.isSafeInteger(expires) || expires <= now || expires - now > 24 * 60 * 60_000 ||
      new Date(expires).toISOString().replace('.000Z', 'Z') !== until) return null;
  return { uid, projectId };
}

export function allowWorkspaceProjectRead(actor: Actor, ids: string[], scope: ReturnType<typeof workspaceReadScope>) {
  return !!scope && actor.roleId === 'MD' && actor.uid === scope.uid && ids.length === 1 && ids[0] === scope.projectId;
}
