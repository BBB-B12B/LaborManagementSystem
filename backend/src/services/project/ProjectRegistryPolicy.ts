// This entitlement applies to the native registry only; it never changes the user's LMS role.
export function isDesignatedRegistryEditor(
  user: {uid:string; id:string; roleCode:string; isActive:boolean} | undefined,
  env: NodeJS.ProcessEnv,
): boolean {
  return env.LMS_SITETALENT_MASTER_CATALOG_ENABLED === 'true' &&
    !!user && user.isActive === true && user.roleCode === 'MD' && user.uid === user.id &&
    (env.LMS_SITETALENT_OWNER_UIDS ?? '').split(',').some(uid => uid.trim() === user.uid);
}
