import { departmentReadOnlyRows } from './SiteTalentDepartmentPolicy';
import { AppError } from '../../api/middleware/errorHandler';
import {
  readSiteTalentMasterCatalog, readSiteTalentProjectRows, siteTalentProjectsEnabled, validSiteTalentProjectId,
} from '../projectService';
import { allowWorkspaceProjectRead, workspaceReadScope } from './SiteTalentWorkspaceReadPolicy';
import { readSiteTalentScope } from './SiteTalentIdentity';

const masterCatalogReadEnabled = () =>
  (siteTalentProjectsEnabled() || process.env.LMS_SITETALENT_PARALLEL_PROJECT_READ_ENABLED === 'true') &&
  process.env.LMS_SITETALENT_MASTER_CATALOG_ENABLED === 'true';

type MasterScope = Pick<Awaited<ReturnType<typeof readSiteTalentScope>>, 'roleId' | 'uid' | 'projectLocationIds'>;

/** Trust only the freshly validated LMS scope. An MD reaches this function
 * only after readSiteTalentScope checks the designated owner's UID. */
function masterAssignedScope(actor: MasterScope): ReadonlySet<string> | null {
  if (actor.roleId === 'GOD') {
    if (!isBridgeOwner(actor.uid)) throw new AppError('Authorized LMS owner required', 403);
    return null;
  }
  if (actor.roleId === 'MD') return null;
  return new Set(actor.projectLocationIds);
}

/** One exact master-scope project lookup; this is not the legacy ids-query scope. */
export async function requireSiteTalentActiveMasterProject(idToken: string, projectId: unknown) {
  if (!masterCatalogReadEnabled()) throw new AppError('SiteTalent master catalog unavailable', 404);
  if (!validSiteTalentProjectId(projectId)) throw new AppError('Invalid project ID', 400);
  const actor = await readSiteTalentScope(idToken);
  const assigned = masterAssignedScope(actor);
  const denied = () => new AppError('SiteTalent project access denied', 403);
  if (assigned && !assigned.has(projectId)) throw denied();
  const [project] = await readSiteTalentProjectRows([projectId]);
  if (project?.id !== projectId || project.status !== 'กำลังดำเนินการอยู่') throw denied();
  return projectId;
}

export async function querySiteTalentProjects(idToken: string, body: unknown) {
  // Parallel read access does not opt native LMS editors into catalog write validation.
  const fullCatalog = siteTalentProjectsEnabled() || process.env.LMS_SITETALENT_PARALLEL_PROJECT_READ_ENABLED === 'true';
  const preview = fullCatalog ? null : workspaceReadScope();
  if (!fullCatalog && !preview) throw new AppError('SiteTalent projects unavailable', 404);
  const actor = await readSiteTalentScope(idToken);
  const ids = (body as { ids?: unknown } | null)?.ids;
  const visibility = (body as { visibility?: unknown } | null)?.visibility;
  if (visibility === "master" || visibility === "master-department") {
    if (!body || Array.isArray(body) || Object.keys(body).length !== 1) throw new AppError('Invalid catalog request',400);
    if (!masterCatalogReadEnabled()) {
      throw new AppError('SiteTalent master catalog unavailable',404);
    }
    if (visibility === "master-department") {
      if (process.env.LMS_SITETALENT_DEPARTMENT_READ_ENABLED !== 'true' ||
          !['AM','FM'].includes(actor.roleId) || !actor.siteTalentDepartment) {
        throw new AppError('SiteTalent department projects unavailable',403);
      }
      return { projects:departmentReadOnlyRows(actor.siteTalentDepartment,await readSiteTalentMasterCatalog()) };
    }
    const assigned = masterAssignedScope(actor);
    if (!assigned) return { projects:await readSiteTalentMasterCatalog() };
    const unique=[...assigned];
    if (unique.length>200) throw new AppError('SiteTalent catalog exceeds the supported size',503);
    const projects=[];
    for(let i=0;i<unique.length;i+=100) projects.push(...await readSiteTalentProjectRows(unique.slice(i,i+100)));
    return { projects };
  }
  const departmentRead = visibility === "department";
  if (!body || Array.isArray(body) || Object.keys(body).length !== (departmentRead ? 2 : 1) ||
      (visibility !== undefined && !departmentRead) ||
      !Array.isArray(ids) || ids.length > 100 || !ids.every(validSiteTalentProjectId)) {
    throw new AppError('Invalid project IDs', 400);
  }
  if (departmentRead) {
    if (!fullCatalog || process.env.LMS_SITETALENT_DEPARTMENT_READ_ENABLED !== "true" ||
        !["AM", "FM"].includes(actor.roleId) || !actor.siteTalentDepartment) {
      throw new AppError('SiteTalent department projects unavailable', 403);
    }
    const rows = await readSiteTalentProjectRows([...new Set(ids)]);
    return { projects: departmentReadOnlyRows(actor.siteTalentDepartment, rows) };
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
