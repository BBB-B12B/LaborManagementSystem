// Only these two fixed internal links survive sign-in; there is no caller-controlled return URL.
export type ProjectEditorLink = { editor: 'create' } | { editor: 'edit'; projectId: string };

export const PROJECT_EDITOR_ROLES = ['GOD', 'FM', 'PM', 'AM'];
export const PROJECT_REGISTRY_ENTRY_ROLES = [...PROJECT_EDITOR_ROLES, 'MD'];
export const PROJECT_MANAGEMENT_PATH = '/project-management/';

export function parseProjectEditorLink(query: Record<string, unknown>): ProjectEditorLink | null {
  if (query.editor === 'create' && query.projectId === undefined) return { editor: 'create' };
  if (query.editor === 'edit' && typeof query.projectId === 'string' &&
      /^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/.test(query.projectId)) {
    return { editor: 'edit', projectId: query.projectId };
  }
  return null;
}
