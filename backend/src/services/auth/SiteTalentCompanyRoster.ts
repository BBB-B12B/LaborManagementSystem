import { AppError } from '../../api/middleware/errorHandler';
import { collections } from '../../config/collections';
import { validSiteTalentProjectId } from '../projectService';
import { querySiteTalentProjects, requireSiteTalentActiveMasterProject } from './SiteTalentProjects';

import { companyPortraitSummaries, companyWorkerKey } from './SiteTalentCompanyPhotos';

const limit = 1000;
type Project = { id: string; status: string };
type DcRecord = { id: string; projectLocationId?: unknown; employeeId?: unknown; name?: unknown; skillId?: unknown; isActive?: unknown };

export function selectRosterScope(requested: string | null, projects: readonly Project[]) {
  const active = projects.filter(p => p.status === 'กำลังดำเนินการอยู่' && validSiteTalentProjectId(p.id));
  if (requested !== null && !active.some(p => p.id === requested)) {
    throw new AppError('SiteTalent project access denied', 403);
  }
  return requested === null ? [...new Set(active.map(p => p.id))] : [requested];
}

export function projectCompanyRoster(rows: readonly DcRecord[], projectIds: readonly string[]) {
  const allowed = new Set(projectIds);
  return rows.flatMap(row => {
    if (!validSiteTalentProjectId(row.id) || typeof row.projectLocationId !== 'string' ||
        !allowed.has(row.projectLocationId) || typeof row.employeeId !== 'string' || !row.employeeId.trim() ||
        typeof row.name !== 'string' || !row.name.trim()) return [];
    return [{
      id: row.id, projectId: row.projectLocationId, code: row.employeeId, name: row.name,
      position: typeof row.skillId === 'string' ? row.skillId : '', active: row.isActive !== false,
    }];
  }).sort((a,b) => a.projectId.localeCompare(b.projectId) || a.code.localeCompare(b.code, 'th', { numeric: true }));
}

export async function readSiteTalentCompanyRoster(token: string, body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 ||
      !Object.prototype.hasOwnProperty.call(body, 'projectId')) throw new AppError('Invalid roster request', 400);
  const { projectId } = body as { projectId: unknown };
  if (projectId !== null && !validSiteTalentProjectId(projectId)) throw new AppError('Invalid project ID', 400);
  const ids = projectId !== null && process.env.LMS_SITETALENT_EXACT_COMPANY_ROSTER_ENABLED === 'true'
    ? [await requireSiteTalentActiveMasterProject(token, projectId)]
    : selectRosterScope(projectId, (await querySiteTalentProjects(token, { visibility: 'master' })).projects);
  const rows: Array<DcRecord & {workerKey:string;workerRevision:string}> = [];
  for (let offset = 0; offset < ids.length; offset += 30) {
    const matches = await collections.dailyContractors
      .where('projectLocationId', 'in', ids.slice(offset, offset + 30))
      .select('projectLocationId', 'employeeId', 'name', 'skillId', 'isActive')
      .limit(limit + 1 - rows.length)
      .get();
    for (const doc of matches.docs) rows.push({ ...doc.data(), id: doc.id, workerKey:companyWorkerKey(doc.createTime), workerRevision:companyWorkerKey(doc.updateTime) });
    if (rows.length > limit) throw new AppError('Company roster exceeds supported size; select one project', 413);
  }
  const workers = projectCompanyRoster(rows, ids);
  const workerIds = new Set(workers.map(w => w.id));
  const info = process.env.LMS_SITETALENT_PROJECT_STATUS_WORKLOAD_SUBJECT
    ? await companyPortraitSummaries(rows.filter(row => workerIds.has(row.id))) : new Map<string,{portraitVersion?:string;photoPending?:true}>();
  return { workers: workers.map(w => ({...w, ...info.get(w.id)})) };
}
