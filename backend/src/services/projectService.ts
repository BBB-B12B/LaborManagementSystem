/**
 * Project Service (Backend)
 * บริการจัดการข้อมูลโครงการ (Backend)
 *
 * Business logic for project management:
 * - CRUD operations with Firestore
 * - Soft delete
 * - Code uniqueness validation
 * - Department-based filtering
 */

import { db } from '../config/firebase';
import { FieldValue, type DocumentSnapshot } from 'firebase-admin/firestore';
import { AppError } from '../api/middleware/errorHandler';

export interface ProjectData {
  code?: string;
  projectCode?: string;
  referenceCode?: string;
  projectName: string;
  department: string;
  projectManager?: string | null;
  status?: string;
  workDays?: number[];
  followCompanyHoliday?: boolean;
}

const PROJECT_COLLECTION = 'Project';
const PROJECT_CODE_PREFIX = 'P';
const PROJECT_CODE_PAD_LENGTH = 3;
const STATUS_THAI_MAP: Record<string, string> = {
  active: 'กำลังดำเนินการอยู่',
  suspended: 'ระงับชั่วคราว',
  completed: 'ปิดโครงการ',
};

export const siteTalentProjectsEnabled = () => process.env.LMS_SITETALENT_PROJECTS_ENABLED === 'true';

const PROJECT_DEPARTMENTS = new Set(['PD01', 'PD02', 'PD03', 'PD04', 'PD05', 'HO', 'WH']);
const PROJECT_STATUSES = new Set(Object.values(STATUS_THAI_MAP));
const PROJECT_ID = /^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/;
const PROJECT_REVISION = /^\d{1,12}:\d{1,9}$/;
export const validSiteTalentProjectId = (id: unknown): id is string =>
  typeof id === 'string' && PROJECT_ID.test(id);

const projectRevision = (doc: DocumentSnapshot) =>
  doc.updateTime ? `${doc.updateTime.seconds}:${doc.updateTime.nanoseconds}` : undefined;

const fullProject = (doc: DocumentSnapshot) => ({
  ...doc.data(), id: doc.id, revision: projectRevision(doc),
});

function bridgeProject(doc: DocumentSnapshot) {
  const raw = doc.data() ?? {};
  const field = (key: string) => typeof raw[key] === 'string' ? raw[key] : '';
  return {
    id: doc.id,
    projectName: field('projectName'),
    projectCode: field('projectCode'),
    referenceCode: field('referenceCode'),
    department: field('department'),
    status: field('status'),
    revision: projectRevision(doc)!,
  };
}

export async function readSiteTalentProjectRows(ids: string[]) {
  if (!ids.length) return [];
  const docs = await db.getAll(...ids.map(id => getProjectCollection().doc(id)));
  return docs.filter(doc => doc.exists).map(bridgeProject);
}

/** Read the canonical catalog for a specifically authorized bridge administrator. */
export async function readSiteTalentMasterCatalog() {
  const max=200;
  const docs=await getProjectCollection().limit(max+1).get();
  if (docs.size>max) throw new AppError('SiteTalent catalog exceeds the supported size; use reviewed pagination', 503);
  return docs.docs.map(bridgeProject);
}

const normalizeStatusValue = (status?: string): string => {
  if (!status) {
    return STATUS_THAI_MAP.active;
  }
  const trimmed = status.trim();
  const lower = trimmed.toLowerCase();
  if (STATUS_THAI_MAP[lower]) {
    return STATUS_THAI_MAP[lower];
  }
  return trimmed;
};

function validateCanonicalMetadata(data: Partial<ProjectData>) {
  if (!siteTalentProjectsEnabled()) return;
  const strings = [['projectName', 3, 200], ['projectCode', 1, 50], ['referenceCode', 1, 50]] as const;
  for (const [key, min, max] of strings) {
    const value = data[key]?.trim();
    if (value !== undefined &&
        (value.length < min || value.length > max || /[\u0000-\u001f\u007f]/.test(value))) {
      throw new AppError('รูปแบบข้อมูลโครงการไม่ถูกต้อง', 400);
    }
  }
  if (data.department !== undefined && !PROJECT_DEPARTMENTS.has(data.department.trim()) ||
      data.status !== undefined && !PROJECT_STATUSES.has(normalizeStatusValue(data.status))) {
    throw new AppError('สังกัดหรือสถานะโครงการไม่ถูกต้อง', 400);
  }
}

const getProjectCollection = () => db.collection(PROJECT_COLLECTION);
const formatProjectCode = (num: number) =>
  `${PROJECT_CODE_PREFIX}${num.toString().padStart(PROJECT_CODE_PAD_LENGTH, '0')}`;

const extractNumericSuffix = (value?: string | null): number | null => {
  if (!value) return null;
  const match = value.match(/(\d+)$/);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isNaN(parsed) ? null : parsed;
};

const incrementProjectCode = (currentCode: string): string => {
  const currentNumber = extractNumericSuffix(currentCode) ?? 0;
  return formatProjectCode(currentNumber + 1);
};

const PROJECT_CACHE_TTL_MS = Number(
  process.env.PROJECT_CACHE_TTL_MS ?? process.env.PROJECT_CACHE_TTL ?? 5 * 60 * 1000
);
const isCacheEnabled = PROJECT_CACHE_TTL_MS > 0;
type CacheEntry<T> = { data: T; expires: number };
const projectCache = new Map<string, CacheEntry<any>>();

const getCacheKey = (prefix: string, payload?: unknown): string =>
  `${prefix}:${JSON.stringify(payload ?? {})}`;

const getCachedValue = <T>(key: string): T | null => {
  if (!isCacheEnabled || siteTalentProjectsEnabled()) return null;
  const entry = projectCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expires) {
    projectCache.delete(key);
    return null;
  }
  return entry.data as T;
};

const setCachedValue = <T>(key: string, value: T): void => {
  if (!isCacheEnabled || siteTalentProjectsEnabled()) return;
  projectCache.set(key, { data: value, expires: Date.now() + PROJECT_CACHE_TTL_MS });
};

const clearProjectCache = (): void => {
  projectCache.clear();
};

const detailCacheKey = (id: string) => getCacheKey('detail', id);

const isCodeTaken = async (code: string): Promise<boolean> => {
  const docSnapshot = await getProjectCollection().doc(code).get();
  if (docSnapshot.exists) {
    return true;
  }

  const existing = await getProjectCollection().where('code', '==', code).limit(1).get();
  return !existing.empty;
};

/**
 * referenceCode is the user-typed, human-chosen project code (distinct from
 * `code` — the auto-generated P00X doc id — and `projectCode`, which already
 * holds the project's abbreviation). It must be unique across projects.
 */
const referenceCodeQuery = (referenceCode: string) =>
  getProjectCollection().where('referenceCode', '==', referenceCode).select().limit(2);
const duplicateReference = (code: string) =>
  new AppError(`รหัสอ้างอิงโครงการ ${code} ถูกใช้งานแล้ว กรุณาเลือกรหัสอื่น`, 409);

const resolveProjectCode = async (preferred?: string): Promise<string> => {
  let candidate = preferred?.trim()?.toUpperCase();
  if (!candidate) {
    candidate = await getNextProjectCode();
  }

  while (await isCodeTaken(candidate)) {
    candidate = incrementProjectCode(candidate);
  }

  return candidate;
};

/**
 * Create a new project
 */
export async function createProject(data: ProjectData, createdBy: string): Promise<any> {
  validateCanonicalMetadata(data);
  const codeUpper = await resolveProjectCode(data.code);
  const projectCodeValue = data.projectCode ? data.projectCode.trim() : '';
  const projectNameValue = data.projectName ? data.projectName.trim() : '';
  const referenceCodeValue = data.referenceCode ? data.referenceCode.trim() : '';

  if (!projectCodeValue) {
    throw new Error('Project code is required');
  }

  if (!referenceCodeValue) {
    throw new Error('กรุณาระบุรหัสอ้างอิงโครงการ');
  }

  if (!projectNameValue) {
    throw new Error('กรุณาระบุชื่อโครงการ');
  }

  if (!data.department || !data.department.trim()) {
    throw new Error('กรุณาระบุสังกัดโครงการ');
  }

  const projectRef = getProjectCollection().doc(codeUpper);

  const projectData = {
    code: codeUpper,
    projectCode: projectCodeValue,
    referenceCode: referenceCodeValue,
    projectName: projectNameValue,
    department: data.department.trim(),
    projectManager: data.projectManager ? data.projectManager.trim() : null,
    status: normalizeStatusValue(data.status),
    workDays: data.workDays !== undefined ? data.workDays : [1, 2, 3, 4, 5, 6],
    followCompanyHoliday:
      data.followCompanyHoliday !== undefined ? data.followCompanyHoliday : true,
    createdBy,
    updatedBy: createdBy,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  await db.runTransaction(async tx => {
    if (!(await tx.get(referenceCodeQuery(referenceCodeValue))).empty) {
      throw duplicateReference(referenceCodeValue);
    }
    tx.create(projectRef, projectData);
  });
  clearProjectCache();
  const result = fullProject(await projectRef.get());
  setCachedValue(detailCacheKey(projectRef.id), result);
  return result;
}

/**
 * Update an existing project
 */
export async function updateProject(
  id: string,
  data: Partial<ProjectData>,
  updatedBy: string,
  options: { revision?: unknown } = {},
): Promise<any> {
  validateCanonicalMetadata(data);
  const projectRef = getProjectCollection().doc(id);
  const compareRevision = siteTalentProjectsEnabled() || options.revision !== undefined;
  if (compareRevision &&
      (typeof options.revision !== 'string' || !PROJECT_REVISION.test(options.revision))) {
    throw new AppError('กรุณาเปิดข้อมูลโครงการใหม่ก่อนบันทึก', 409);
  }

  // Prevent changing primary project code (doc id)
  if (data.code && data.code.toUpperCase() !== id.toUpperCase()) {
    throw new Error('ไม่สามารถเปลี่ยนลำดับโครงการได้ กรุณาสร้างโครงการใหม่');
  }

  let projectCodeValue: string | undefined;
  if (data.projectCode !== undefined) {
    const trimmed = typeof data.projectCode === 'string' ? data.projectCode.trim() : '';
    if (!trimmed) {
      throw new Error('Project code is required');
    }
    projectCodeValue = trimmed;
  }

  let referenceCodeValue: string | undefined;
  if (data.referenceCode !== undefined) {
    const trimmed = typeof data.referenceCode === 'string' ? data.referenceCode.trim() : '';
    if (!trimmed) {
      throw new Error('กรุณาระบุรหัสอ้างอิงโครงการ');
    }
    referenceCodeValue = trimmed;
  }

  if (data.department !== undefined && !String(data.department).trim()) {
    throw new Error('กรุณาระบุสังกัดโครงการ');
  }

  if (data.projectName !== undefined && !String(data.projectName).trim()) {
    throw new Error('กรุณาระบุชื่อโครงการ');
  }

  const updateData: any = {
    projectCode: projectCodeValue,
    referenceCode: referenceCodeValue,
    projectName:
      data.projectName !== undefined
        ? data.projectName
          ? data.projectName.trim()
          : undefined
        : undefined,
    department: data.department ? data.department.trim() : undefined,
    projectManager:
      data.projectManager !== undefined
        ? data.projectManager
          ? data.projectManager.trim()
          : null
        : undefined,
    status: data.status ? normalizeStatusValue(data.status) : undefined,
    workDays: data.workDays !== undefined ? data.workDays : undefined,
    followCompanyHoliday:
      data.followCompanyHoliday !== undefined ? data.followCompanyHoliday : undefined,
    updatedBy,
    updatedAt: FieldValue.serverTimestamp(),
  };

  Object.keys(updateData).forEach((key) => {
    if (updateData[key] === undefined) {
      delete updateData[key];
    }
  });

  await db.runTransaction(async tx => {
    const current = await tx.get(projectRef);
    if (!current.exists) throw new AppError('ไม่พบโครงการ', 404);
    if (compareRevision && options.revision !== projectRevision(current)) {
      throw new AppError('ข้อมูลโครงการเปลี่ยนแล้ว กรุณาปิดและเปิดแบบฟอร์มใหม่ก่อนบันทึก', 409);
    }
    if (referenceCodeValue) {
      const existing = await tx.get(referenceCodeQuery(referenceCodeValue));
      if (existing.docs.some(doc => doc.id !== id)) throw duplicateReference(referenceCodeValue);
    }
    tx.update(projectRef, updateData);
  });

  clearProjectCache();
  const updatedDoc = await projectRef.get();
  if (!updatedDoc.exists) throw new AppError('ไม่พบโครงการ', 404);
  const updatedData = fullProject(updatedDoc);
  setCachedValue(detailCacheKey(updatedDoc.id), updatedData);
  return updatedData;
}

/**
 * Delete a project (soft delete)
 */
export async function deleteProject(id: string): Promise<void> {
  const projectRef = getProjectCollection().doc(id);
  const projectDoc = await projectRef.get();

  if (!projectDoc.exists) {
    throw new Error('ไม่พบโครงการ');
  }

  if (process.env.LMS_SITETALENT_MASTER_CATALOG_ENABLED === 'true') {
    // The master ID remains reserved, and both systems retain prior history.
    await projectRef.update({status: STATUS_THAI_MAP.completed, updatedAt: FieldValue.serverTimestamp()});
  } else {
    await projectRef.delete();
  }

  clearProjectCache();
  projectCache.delete(detailCacheKey(id));
}

/**
 * Get project by ID
 */
export async function getProjectById(id: string): Promise<any> {
  const cachedDetail = getCachedValue<any>(detailCacheKey(id));
  if (cachedDetail) {
    return cachedDetail;
  }

  const projectDoc = await getProjectCollection().doc(id).get();

  if (!projectDoc.exists) {
    throw new Error('ไม่พบโครงการ');
  }

  const project = fullProject(projectDoc);
  setCachedValue(detailCacheKey(id), project);
  return project;
}

/**
 * Get all projects with filters
 */
export async function getAllProjects(filters?: {
  department?: string;
  status?: string;
  isActive?: boolean;
  search?: string;
}): Promise<any[]> {
  const cacheKey = getCacheKey('list', filters);
  const cached = getCachedValue<any[]>(cacheKey);
  if (cached) {
    return cached;
  }

  let query: any = getProjectCollection();

  // Apply filters
  if (filters?.department) {
    query = query.where('department', '==', filters.department.trim());
  }

  if (filters?.status) {
    query = query.where('status', '==', normalizeStatusValue(filters.status));
  }

  const snapshot = await query.get();
  let projects = snapshot.docs.map(fullProject);

  if (filters?.isActive !== undefined) {
    const activeStatus = normalizeStatusValue('active');
    projects = projects.filter((p: any) =>
      filters.isActive ? p.status === activeStatus : p.status !== activeStatus
    );
  }

  // Apply search filter (client-side for now)
  if (filters?.search) {
    const searchLower = filters.search.toLowerCase();
    projects = projects.filter(
      (p: any) =>
        (p.projectName || '').toLowerCase().includes(searchLower) ||
        p.code.toLowerCase().includes(searchLower) ||
        (p.projectCode || '').toLowerCase().includes(searchLower)
    );
  }

  projects.sort((a: any, b: any) => {
    const codeA = (a.code || '').toString();
    const codeB = (b.code || '').toString();
    return codeA.localeCompare(codeB);
  });

  setCachedValue(cacheKey, projects);
  return projects;
}

export async function getNextProjectCode(): Promise<string> {
  const snapshot = await getProjectCollection().get();
  let maxNumber = 0;

  snapshot.forEach((doc) => {
    const data = doc.data() as { code?: string } | undefined;
    const updateMax = (value?: string) => {
      const parsed = extractNumericSuffix(value);
      if (parsed !== null && parsed > maxNumber) {
        maxNumber = parsed;
      }
    };

    updateMax(data?.code);
    updateMax(doc.id);
  });

  const nextNumber = maxNumber + 1;
  return formatProjectCode(Math.max(nextNumber, 1));
}

/**
 * Get active projects only
 */
export async function getActiveProjects(): Promise<any[]> {
  return getAllProjects({ status: STATUS_THAI_MAP.active });
}

export async function getDepartments(): Promise<string[]> {
  const snapshot = await getProjectCollection().get();
  const departments = new Set<string>();
  snapshot.forEach((doc) => {
    const data = doc.data() as any;
    if (data.department) {
      departments.add(String(data.department));
    }
  });
  return Array.from(departments).sort((a, b) => a.localeCompare(b));
}
