import { AppError } from '../../api/middleware/errorHandler';
import {
  readSiteTalentProjectRows, siteTalentProjectsEnabled, validSiteTalentProjectId,
} from '../projectService';
import { allowWorkspaceProjectRead, workspaceReadScope } from './SiteTalentWorkspaceReadPolicy';
import { readSiteTalentScope } from './SiteTalentIdentity';

export async function querySiteTalentProjects(idToken: string, body: unknown) {
  // Parallel read access does not opt native LMS editors into catalog write validation.
  const fullCatalog = siteTalentProjectsEnabled() || process.env.LMS_SITETALENT_PARALLEL_PROJECT_READ_ENABLED === 'true';
  const preview = fullCatalog ? null : workspaceReadScope();
  if (!fullCatalog && !preview) throw new AppError('SiteTalent projects unavailable', 404);
  const actor = await readSiteTalentScope(idToken);
  const ids = (body as { ids?: unknown } | null)?.ids;
  if (!body || Array.isArray(body) || Object.keys(body).length !== 1 ||
      !Array.isArray(ids) || ids.length > 100 || !ids.every(validSiteTalentProjectId)) {
    throw new AppError('Invalid project IDs', 400);
  }
  if (!fullCatalog) {
    if (!allowWorkspaceProjectRead(actor, ids, preview)) throw new AppError('SiteTalent projects unavailable', 404);
    return { projects: await readSiteTalentProjectRows(ids) };
  }
  if (actor.roleId === 'GOD' && !isBridgeOwner(actor.uid)) {
    throw new AppError('Authorized LMS owner required', 403);
  }
  // A delegated SiteTalent owner can only read explicitly integrated LMS projects.
  const assigned = new Set(actor.roleId === 'MD'
    ? (process.env.LMS_SITETALENT_OWNER_PROJECT_IDS ?? '').split(',').map(id => id.trim()).filter(validSiteTalentProjectId)
    : actor.projectLocationIds);
  const allowed = [...new Set(ids)].filter(id => actor.roleId === 'GOD' || assigned.has(id));
  return { projects: await readSiteTalentProjectRows(allowed) };
}

function isBridgeOwner(uid: string) {
  return (process.env.LMS_SITETALENT_GOD_UIDS ?? '').split(',').map(value => value.trim()).includes(uid);
}
