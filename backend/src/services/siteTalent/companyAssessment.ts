import { randomUUID } from 'node:crypto';
import type { DocumentSnapshot, Firestore, Timestamp, Transaction } from 'firebase-admin/firestore';
import { AppError } from '../../api/middleware/errorHandler';
import { activeProfile, validAccountAdminId } from '../auth/SiteTalentAccountAdminPolicy';
import { COMPANY_RECORDS, TRANSFER_LOCKS } from './companyTransfer';

export const COMPANY_ASSESSMENTS = 'lmsPrivateSiteTalentCompanyAssessments';
export const COMPANY_ASSESSMENT_QUEUES = 'lmsPrivateSiteTalentCompanyAssessmentQueues';
export const COMPANY_ASSESSMENT_GUARDS = 'lmsPrivateSiteTalentCompanyAssessmentGuards';
const HISTORY_LIMIT = 30;
const SEARCH_LIMIT = 30;
const QUEUE_LIMIT = 60;
const ROSTER_LIMIT = 1_000;
const SKILLS = new Set(Array.from({length:17}, (_, i) => 's'+String(i+1).padStart(2,'0')));
const ACTIVE = 'กำลังดำเนินการอยู่';
// No wildcard ID or project chosen from client input grants permission. The
// explicit deployment switch still requires the exact currently-active LMS project.
function mayPropose() {
  return process.env.LMS_SITETALENT_COMPANY_ASSESSMENT_WRITE_SCOPE==='all-active';
}

type Level = 0 | 1 | 2;
type Score = Record<string, Level>;
type Decision = 'APPROVE' | 'REJECT';
type Pending = {
  proposalId: string; projectId: string; skills: Score; note: string; proposedAt: string;
  proposer: string; proposerEmployeeCode: string; baseRevision: number; workerVersion: string;
};
type Entry = {
  proposalId: string; projectId: string; decision: Decision; skills: Score; note: string;
  reviewNote: string; proposedAt: string; decidedAt: string;
};
type Audit = Entry & { reviewer: string; proposer: string; proposerEmployeeCode: string; before: Score; submittedSkills: Score };
type Profile = { skills: Score; revision: number; pending: Pending | null; history: Entry[] };
type Permissions = { canPropose: boolean; canDecide: boolean };
const empty = (): Profile => ({skills:{},revision:0,pending:null,history:[]});
const bad = () => new AppError('รูปแบบคำขอประเมินไม่ถูกต้อง',400);
const denied = () => new AppError('ไม่มีสิทธิ์ประเมินแรงงานในโครงการนี้',403);
const stale = () => new AppError('ข้อมูลประเมินหรือสังกัดเปลี่ยนแล้ว กรุณาเปิดใหม่',409);
const waiting = () => new AppError('มีข้อเสนอคะแนนรอตรวจ กรุณาดำเนินการใบเดิมก่อน',409);
const held = () => new AppError('แรงงานรายนี้มีใบโอนรอดำเนินการ ยังเปลี่ยนผลประเมินไม่ได้',409);
const own = (o:object,k:string) => Object.prototype.hasOwnProperty.call(o,k);
const obj = (o:unknown): o is Record<string,unknown> => !!o && typeof o==='object' && !Array.isArray(o);
const stamp = (t?:Pick<Timestamp,'seconds'|'nanoseconds'>) => t ? t.seconds+':'+t.nanoseconds : '';
const rowActive = (s:DocumentSnapshot) => s.exists && s.get('isActive')!==false && s.get('isDeleted')!==true;
const projectActive = (s:DocumentSnapshot) => s.exists && s.get('status')===ACTIVE && s.get('isActive')!==false && s.get('isDeleted')!==true;
const listed = (key:string,uid:string) => (process.env[key]??'').split(',').some(x=>x.trim()===uid);

function permissions(uid:string, profile:Record<string,unknown>|undefined, site:string): Permissions {
  const active = activeProfile(profile);
  const role = active ? profile.roleId : undefined;
  const assigned = active && Array.isArray(profile.projectLocationIds) && profile.projectLocationIds.includes(site);
  const canDecide = (role==='MD' && listed('LMS_SITETALENT_OWNER_UIDS',uid)) ||
    (role==='GOD' && listed('LMS_SITETALENT_GOD_UIDS',uid)) || (role==='AM' && assigned);
  return {canDecide,canPropose:canDecide || (role==='FM' && assigned)};
}

/** Only attaches data to one actual lifetime of a roster document, not an editable employee code. */
export function assessmentInstance(db: Firestore, person: DocumentSnapshot) {
  const instance = stamp(person.createTime);
  return instance ? db.collection(COMPANY_ASSESSMENTS).doc(person.id).collection('instances').doc(instance) : null;
}

/** Ordinary roster edits do not read assessment state or change prior results.
 * Moving or disabling an existing person must share a transaction with this guard. */
export async function guardRosterAssessmentChange(db:Firestore,tx:Transaction,person:DocumentSnapshot,
  after:{projectLocationId?:unknown;isActive?:unknown;isDeleted?:unknown}|null){
  const before=person.data();
  if(!before)return;
  const reduced=!after||after.projectLocationId!==before.projectLocationId||
    (before.isActive!==false&&after.isActive===false)||(before.isDeleted!==true&&after.isDeleted===true);
  if(!reduced)return;
  const assessment=assessmentInstance(db,person);
  if(assessment&&(await tx.get(assessment)).get('pending'))
    throw new AppError('มีข้อเสนอประเมินรอตรวจ ให้จัดการใน SiteTalent ก่อนย้ายหรือปิดทะเบียน',409);
}

/** Manual destructive/identity-migration scripts have no approved assessment
 * migration semantics. Refuse previously assessed records, not only pending ones. */
export async function guardAssessmentIdentityReplacement(db:Firestore,tx:Transaction,person:DocumentSnapshot){
  const assessment=assessmentInstance(db,person);
  if(assessment&&(await tx.get(assessment)).exists)
    throw new AppError('ทะเบียนนี้มีผลประเมินใน SiteTalent ต้องวางแผนย้ายประวัติก่อนแทนที่รหัส',409);
}


function compactScores(raw: unknown, optional: boolean): Score|undefined {
  if (optional && raw===undefined) return undefined;
  if (!obj(raw)) throw bad();
  const entries=Object.entries(raw);
  if (!entries.length || entries.length>SKILLS.size ||
      entries.some(([k,v])=>!SKILLS.has(k)||(v!==0&&v!==1&&v!==2))) throw bad();
  return Object.fromEntries(entries.sort(([a],[b])=>a.localeCompare(b))) as Score;
}
function compactText(raw: unknown, limit:number) {
  if (raw===undefined) return '';
  if (typeof raw!=='string' || raw.length>limit || /[\p{Cc}\p{Cf}]/u.test(raw)) throw bad();
  const value=raw.normalize('NFKC').trim();
  if(value.length>limit)throw bad();
  return value;
}
function sameScore(a:Score,b:Score) {
  return Object.keys(a).length===Object.keys(b).length && Object.entries(a).every(([k,v])=>own(b,k)&&b[k]===v);
}

function visibleDetails(state:Profile, access:Permissions, workerVersion:string, profile:Record<string,unknown>, uid:string) {
  const {pending} = state;
  return {revision:state.revision,workerVersion,...access,
    skills:access.canDecide ? state.skills : {},
    pending:access.canDecide && pending ? {proposalId:pending.proposalId,skills:pending.skills,note:pending.note,
      proposedAt:pending.proposedAt,proposerEmployeeCode:pending.proposerEmployeeCode} : null,
    history:access.canDecide ? state.history.flatMap(entry => {
      const mayReadSource = permissions(uid,profile,entry.projectId).canDecide;
      if (mayReadSource) return [entry];
      // Approved skill outcomes follow employees; private source reviews do not.
      return entry.decision==='APPROVE' ? [{...entry,note:'',reviewNote:'',projectId:''}] : [];
    }) : [],
  };
}

const baseKeys=['action','projectId','workerId'];
const actionKeys = {
  details: baseKeys,
  propose: [...baseKeys,'skills','note','revision','workerVersion','proposerEmployeeCode'],
  decide: [...baseKeys,'proposalId','decision','skills','note'],
} as const;

/** Authentication and runtime identity are checked by the outer service.
 * Every Firestore write/read repeats current assignment, active project and actor scope inside its transaction. */
export async function runCompanyAssessment(db: Firestore,uid: string,input: unknown) {
  if (!obj(input) || !validAccountAdminId(uid) || !validAccountAdminId(input.projectId)) throw bad();
  const projectId = input.projectId;
  const user = db.collection('users').doc(uid);
  const project = db.collection('Project').doc(projectId);
  const roster = db.collection(COMPANY_RECORDS);
  const action=input.action;
  const projectQueue=db.collection(COMPANY_ASSESSMENT_QUEUES).doc(projectId).collection('pending');
  const projectWorker=(person:DocumentSnapshot)=>{
    const d=person.data();
    return rowActive(person)&&validAccountAdminId(person.id)&&d?.projectLocationId===projectId&&
      typeof d.employeeId==='string'&&typeof d.name==='string' ?
      [{workerId:person.id,projectId,code:d.employeeId,name:d.name,position:typeof d.skillId==='string'?d.skillId:''}] : [];
  };
  if(action==='queue'){
    if(Object.keys(input).some(k=>!['action','projectId'].includes(k)))throw bad();
    return db.runTransaction(async tx=>{
      const [profile,site]=await tx.getAll(user,project);
      if(!permissions(uid,profile.data(),projectId).canDecide||!projectActive(site))throw denied();
      const indexes=await tx.get(projectQueue.limit(QUEUE_LIMIT+1));
      const selected=indexes.docs.slice(0,QUEUE_LIMIT);
      // Only pending workers are looked up. Do not expose stale entries left by privileged roster maintenance.
      const rows=selected.length?await tx.getAll(...selected.map(x=>roster.doc(x.id))):[];
      const keys=new Map(selected.map(x=>[x.id,x.get('workerKey')]));
      return {workers:rows.flatMap(w=>stamp(w.createTime)===keys.get(w.id)?projectWorker(w):[]),
        truncated:indexes.size>QUEUE_LIMIT};
    });
  }
  if (action==='search') {
    if(!mayPropose())throw denied();
    if (Object.keys(input).some(k=>!['action','projectId','query'].includes(k))) throw bad();
    const q = compactText(input.query,72).toLocaleLowerCase('th');
    // Scan at most one authorized project's bounded roster and rank code matches first.
    const rows = roster.where('projectLocationId','==',projectId)
      .select('employeeId','name','skillId','projectLocationId','isActive','isDeleted').limit(ROSTER_LIMIT+1);
    return db.runTransaction(async tx=>{
      const [profile,site]=await tx.getAll(user,project);
      if (!permissions(uid,profile.data(),projectId).canPropose || !projectActive(site)) throw denied();
      const found=await tx.get(rows);
      if(found.size>ROSTER_LIMIT)throw new AppError('ทะเบียนมีรายการเกินขนาดที่รองรับ',409);
      const fold=(x:string)=>x.normalize('NFKC').trim().toLocaleLowerCase('th');
      const workers=found.docs.flatMap(projectWorker).filter(w=>!q||fold(w.code).includes(q)||fold(w.name).includes(q))
        .sort((a,b)=>Number(fold(b.code)===q)-Number(fold(a.code)===q)||a.name.localeCompare(b.name,'th')||a.code.localeCompare(b.code));
      return {workers:workers.slice(0,SEARCH_LIMIT),truncated:workers.length>SEARCH_LIMIT};
    });
  }
  if ((action!=='details'&&action!=='propose'&&action!=='decide') || !validAccountAdminId(input.workerId) ||
      Object.keys(input).some(k=>!(actionKeys[action] as readonly string[]).includes(k))) throw bad();
  const workerId=input.workerId;
  const skills=action==='details'?undefined:compactScores(input.skills,action==='decide');
  const note=action==='details'?'':compactText(input.note,300);
  const employeeCode=action==='propose'?compactText(input.proposerEmployeeCode,64):'';
  const revision=input.revision, version=input.workerVersion;
  if(action==='propose'&&(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<0||
      typeof version!=='string'||!/^\d{1,13}:\d{1,9}$/.test(version)))throw bad();
  const id=input.proposalId, decision=input.decision;
  if(action==='decide'&&(!validAccountAdminId(id)||(decision!=='APPROVE'&&decision!=='REJECT')||
      (decision==='REJECT'&&skills!==undefined)))throw bad();
  const proposerId=action==='propose'?randomUUID():'';
  const at=new Date().toISOString();
  const person=roster.doc(workerId);
  const lock=db.collection(TRANSFER_LOCKS).doc(workerId);
  const directWriteGuard=db.collection(COMPANY_ASSESSMENT_GUARDS).doc(workerId);
  return db.runTransaction(async tx=>{
    const [profileDoc,site,worker,hold]=await tx.getAll(user,project,person,lock);
    const profile=profileDoc.data();
    const access=permissions(uid,profile,projectId);
    if (!profile||!access.canPropose||!projectActive(site)||!rowActive(worker)||
        worker.get('projectLocationId')!==projectId ||
        (action==='decide'&&!access.canDecide)) throw denied();
    const workerVersion=stamp(worker.updateTime);
    const record=assessmentInstance(db,worker);
    if(!record||!workerVersion)throw stale();
    if(action!=='details'&&hold.exists)throw held();
    const found=await tx.get(record);
    const state=found.exists ? found.data() as Profile : empty();
    const show=(value:Profile) => visibleDetails(value,access,workerVersion,profile,uid);
    if(action==='details'){
      // An out-of-band reassignment must not expose the old site's pending proposal.
      const visible=state.pending?.projectId===projectId ? state : {...state,pending:null};
      return {...show(visible),canPropose:mayPropose()&&!hold.exists&&(!state.pending||state.pending.projectId===projectId)&&access.canPropose,
        canDecide:!hold.exists&&access.canDecide};
    }
    if(action==='propose'&&skills){
      if(!mayPropose())throw denied();
      if(version!==workerVersion)throw stale();
      if(!access.canDecide&&!employeeCode)throw new AppError('ระบุรหัสพนักงานผู้เสนอผลประเมิน',400);
      const current=state.pending;
      if (current) {
        if (current.projectId===projectId&&current.proposer===uid&&current.workerVersion===version&&
            current.baseRevision===revision&&current.note===note&&current.proposerEmployeeCode===employeeCode&&
            sameScore(current.skills,skills))return show(state);
        throw waiting();
      }
      if(revision!==state.revision)throw stale();
      const pending:Pending={proposalId:proposerId,projectId,skills,note,proposedAt:at,proposer:uid,
        proposerEmployeeCode:employeeCode,baseRevision:state.revision,workerVersion};
      const next={...state,pending,revision:state.revision+1};
      tx.set(record,next);
      const workerKey=stamp(worker.createTime);
      tx.set(projectQueue.doc(workerId),{workerKey});
      // Private Rules-visible marker, independent from the per-project inbox.
      tx.set(directWriteGuard,{workerKey,projectId,proposalId:pending.proposalId});
      return show(next);
    }
    if(action!=='decide'||typeof id!=='string'||(decision!=='APPROVE'&&decision!=='REJECT'))throw bad();
    const auditRef=record.collection('reviewAudit').doc(id);
    const current=state.pending;
    if (!current||current.proposalId!==id) {
      const before=(await tx.get(auditRef)).data() as Audit|undefined;
      if(before?.reviewer===uid&&before.projectId===projectId&&before.decision===decision&&
          (!skills||sameScore(before.skills,skills))&&before.reviewNote===note)
        return show(state.pending?.projectId===projectId ? state : {...state,pending:null});
      throw stale();
    }
    if(current.projectId!==projectId)throw stale();
    if(skills&&Object.keys(skills).some(k=>!own(current.skills,k)))throw bad();
    const applied = decision==='APPROVE' ? (skills??current.skills) : current.skills;
    const result:Entry={proposalId:id,projectId,decision,skills:applied,note:current.note,
      reviewNote:note,proposedAt:current.proposedAt,decidedAt:at};
    const next:Profile={skills:decision==='APPROVE'?{...state.skills,...applied}:state.skills,
      revision:state.revision+1,pending:null,history:[result,...state.history].slice(0,HISTORY_LIMIT)};
    const audit:Audit={...result,reviewer:uid,proposer:current.proposer,proposerEmployeeCode:current.proposerEmployeeCode,
      before:state.skills,submittedSkills:current.skills};
    tx.create(auditRef,audit);
    tx.set(record,next);
    tx.delete(projectQueue.doc(workerId));
    tx.delete(directWriteGuard);
    return show(next);
  });
}

// The default-off guest inbox uses the same exact site scope, score vocabulary,
// employee incarnation, revision and audit format. No guest path calls the
// managed proposal writer or creates a transfer hold.
export {
  type Score as CompanyScore, type Profile as CompanyAssessmentProfile, type Entry as CompanyAssessmentEntry,
  type Audit as CompanyAssessmentAudit,
  rowActive as activeAssessmentWorker, projectActive as activeAssessmentProject,
  permissions as companyAssessmentPermissions, compactScores as parseCompanyAssessmentScores,
  compactText as parseCompanyAssessmentText, empty as emptyCompanyAssessmentProfile,
  stamp as assessmentDocumentVersion,
};
