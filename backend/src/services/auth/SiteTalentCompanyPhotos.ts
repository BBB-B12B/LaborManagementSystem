import { randomUUID } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { AppError } from '../../api/middleware/errorHandler';
import { db } from '../../config/firebase';
import { COLLECTIONS } from '../../config/collections';
import { activeProject } from './SiteTalentAccountAdminPolicy';
import { readSiteTalentScope } from './SiteTalentIdentity';

export const COMPANY_PHOTO_PATH = '/sitetalent/company-photos';
const id = (v: unknown): v is string => typeof v === 'string' && /^(?!__.*__$)[a-zA-Z0-9_-]{1,128}$/.test(v);
const denied = () => new AppError('ไม่มีสิทธิ์จัดการรูปแรงงานในโครงการนี้', 403);
const bad = () => new AppError('รูปแบบคำขอไม่ถูกต้อง', 400);
const conflict = () => new AppError('รายการเปลี่ยนแล้ว กรุณาเปิดใหม่', 409);
const missing = () => new AppError('ไม่พบรูป', 404);
const cards = () => db.collection('lmsPrivateSiteTalentCompanyPhotos');
type Gallery = { workerKey: string; ids: string[]; coverId: string; version: string };
type Pending = { requestId: string; workerKey: string; projectId: string; workerRevision: string; proposer: string; photos: Buffer[] };
const empty = { ids: [] as string[], coverId: '', version: '' };
const stamp = (v?: {seconds: number; nanoseconds: number}) => v ? v.seconds + ':' + v.nanoseconds : '';
const selectedId = (requestId: string, i: number) => i ? requestId + '-' + (i + 1) : requestId;

export function chooseCompanyPhotoGallery(old: Pick<Gallery, 'ids'|'coverId'>, requestId: string, count: number, rawKeep: unknown, rawCover: unknown) {
  const fresh = Array.from({length:count}, (_, i) => selectedId(requestId, i));
  const all = [...old.ids, ...fresh];
  if (rawKeep === undefined && all.length > 10) throw new AppError('เลือกภาพที่จะเก็บไว้ก่อนอนุมัติ (ไม่เกิน 10 ภาพ)', 409);
  const chosen = rawKeep ?? all;
  if (!Array.isArray(chosen) || chosen.length > 10 || !chosen.every(x => id(x) && all.includes(x)) ||
      new Set(chosen).size !== chosen.length || !fresh.some(x => chosen.includes(x)) ||
      (all.length <= 10 && old.ids.some(x => !chosen.includes(x)))) throw bad();
  if (rawCover !== undefined && (!id(rawCover) || !chosen.includes(rawCover))) throw bad();
  const ids = all.filter(x => chosen.includes(x));
  return { ids, coverId: typeof rawCover === 'string' ? rawCover : ids.includes(old.coverId) ? old.coverId : ids[0], fresh };
}

export async function companyPortraitSummaries(workers: readonly {id:string; workerKey:string; workerRevision:string; projectLocationId?:unknown}[]) {
  const info = new Map<string,{portraitVersion?:string;photoPending?:true}>();
  const allowed=new Map(workers.map(w=>[w.id,w]));
  for (let i = 0; i < workers.length; i += 30) {
    const ids = workers.slice(i, i + 30).map(w=>w.id);
    const rows = await cards().where(FieldPath.documentId(),'in',ids)
      .select('workerKey','version','pendingProjectId','pendingWorkerRevision').get();
    for (const row of rows.docs) {
      const data=row.data(), worker=allowed.get(row.id);
      if (!worker?.workerKey || worker.workerKey!==data.workerKey) continue;
      info.set(row.id,{
        ...(id(data.version)?{portraitVersion:data.version}:{}),
        ...(data.pendingProjectId===worker.projectLocationId&&data.pendingWorkerRevision===worker.workerRevision?{photoPending:true}:{}),
      });
    }
  }
  return info;
}
export const companyWorkerKey = stamp;

function decode(value: unknown) {
  if (typeof value !== 'string' || value.length > 174764 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw bad();
  const buffer = Buffer.from(value, 'base64');
  if (buffer.length < 5 || buffer.length > 128 * 1024 || buffer[0] !== 255 || buffer[1] !== 216 ||
      buffer[2] !== 255 || buffer.at(-2) !== 255 || buffer.at(-1) !== 217 || buffer.toString('base64') !== value) throw bad();
  return buffer;
}

function roleAllowed(uid: string, role: unknown, assigned: unknown, projectId: string) {
  const owner = (key:string) => (process.env[key] ?? '').split(',').map(x => x.trim()).includes(uid);
  return role === 'GOD' ? owner('LMS_SITETALENT_GOD_UIDS') :
    role === 'MD' ? owner('LMS_SITETALENT_OWNER_UIDS') :
    role === 'AM' && Array.isArray(assigned) && assigned.includes(projectId);
}
export async function companyPhotos(token: string, input: unknown) {
  if (process.env.LMS_SITETALENT_MASTER_CATALOG_ENABLED !== 'true') throw missing();
  const actor = await readSiteTalentScope(token);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad();
  const { action, workerId, projectId, requestId, photoId, index, photos, decision, keepPhotoIds, coverPhotoId } = input as Record<string,unknown>;
  if (!id(workerId) || !id(projectId)) throw bad();
  if (!roleAllowed(actor.uid, actor.roleId, actor.projectLocationIds, projectId)) throw denied();
  if (typeof action !== 'string' || !['details','cover','photo','pending-photo','upload','decide'].includes(action)) throw bad();
  if (action === 'photo' && !id(photoId)) throw bad();
  if (action === 'pending-photo' && (!id(requestId) || typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 2)) throw bad();
  if (action === 'decide' && (!id(requestId) || (decision !== 'APPROVE' && decision !== 'REJECT'))) throw bad();
  const batch = action === 'upload' ? (Array.isArray(photos) && photos.length >= 1 && photos.length <= 3 ? photos.map(decode) : null) : null;
  if (action === 'upload' && !batch) throw bad();

  const card = cards().doc(workerId);
  const queue = card.collection('pending').doc('current');
  const media = card.collection('images');
  return db.runTransaction(async tx => {
    const [user, project, person, stored] = await Promise.all([
      tx.get(db.collection(COLLECTIONS.USERS).doc(actor.uid)),
      tx.get(db.collection(COLLECTIONS.PROJECT_LOCATIONS).doc(projectId)),
      tx.get(db.collection(COLLECTIONS.DAILY_CONTRACTORS).doc(workerId)),
      tx.get(card),
    ]);
    const profile = user.data();
    const worker = person.data();
    if (!profile || profile.isActive !== true || profile.isDeleted === true ||
        !roleAllowed(actor.uid, profile.roleId, profile.projectLocationIds, projectId) ||
        (!activeProject(project.data()) || project.get('status')!=='กำลังดำเนินการอยู่') || !worker || worker.isDeleted === true || worker.projectLocationId !== projectId) throw denied();
    const workerKey = stamp(person.createTime);
    const workerRevision = stamp(person.updateTime);
    if (!workerKey || !workerRevision) throw missing();
    const record = stored.data() as Gallery | undefined;
    const gallery = record?.workerKey === workerKey ? record : empty;
    if (action === 'cover' || action === 'photo') {
      const target = action === 'cover' ? gallery.coverId : String(photoId);
      if (!gallery.ids.includes(target)) throw missing();
      const jpeg = (await tx.get(media.doc(target))).get('jpeg');
      if (!(jpeg instanceof Uint8Array)) throw missing();
      return { jpeg: Buffer.from(jpeg) };
    }
    const pending = (await tx.get(queue)).data() as Pending | undefined;
    const current = pending && worker.isActive !== false && pending.workerKey === workerKey &&
      pending.projectId === projectId && pending.workerRevision === workerRevision ? pending : null;
    if (action === 'details') return { gallery:{ids:gallery.ids,coverId:gallery.coverId,version:gallery.version}, pending:current ? { requestId:current.requestId, photoCount:current.photos.length } : null };
    if (action === 'pending-photo') {
      const jpeg = current && current.requestId === requestId ? current.photos[index as number] : undefined;
      if (!(jpeg instanceof Uint8Array)) throw missing();
      return { jpeg: Buffer.from(jpeg) };
    }
    if (worker.isActive === false) throw denied();
    if (action === 'upload' && batch) {
      if (current) throw new AppError('มีรูปชุดก่อนหน้ารอตรวจอยู่',409);
      const next: Pending = { requestId:randomUUID(), workerKey, projectId, workerRevision, proposer:actor.uid, photos:batch };
      if (record && record.workerKey !== workerKey) for (const old of record.ids) tx.delete(media.doc(old));
      tx.set(queue,next);
      tx.set(card,{workerKey,ids:gallery.ids,coverId:gallery.coverId,version:gallery.version,pendingProjectId:projectId,pendingWorkerRevision:workerRevision});
      return { requestId:next.requestId };
    }
    if (action !== 'decide' || !current || current.requestId !== requestId) throw conflict();
    if (decision === 'APPROVE') {
      const next = chooseCompanyPhotoGallery(gallery,current.requestId,current.photos.length,keepPhotoIds,coverPhotoId);
      for (const previous of (record?.ids ?? [])) if (!next.ids.includes(previous)) tx.delete(media.doc(previous));
      next.fresh.forEach((nextId,i) => { if (next.ids.includes(nextId)) tx.create(media.doc(nextId),{ jpeg:current.photos[i] }); });
      tx.set(card,{workerKey, ids:next.ids, coverId:next.coverId, version:current.requestId});
    } else {
      tx.set(card,{workerKey,ids:gallery.ids,coverId:gallery.coverId,version:gallery.version});
    }
    tx.create(card.collection('audit').doc(current.requestId),{ decision, reviewer:actor.uid, proposer:current.proposer, projectId, at:new Date() });
    tx.delete(queue);
    return { status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED' };
  });
}
