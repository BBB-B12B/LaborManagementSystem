import { createHash, randomUUID } from 'node:crypto';
import { FieldValue, type Firestore, type Timestamp, type Transaction } from 'firebase-admin/firestore';
import { AppError } from '../../api/middleware/errorHandler';
import { validAccountAdminId } from '../auth/SiteTalentAccountAdminPolicy';
import {
  activeAssessmentProject, activeAssessmentWorker, assessmentDocumentVersion, assessmentInstance,
  companyAssessmentPermissions, emptyCompanyAssessmentProfile,
  parseCompanyAssessmentScores, parseCompanyAssessmentText,
  type CompanyAssessmentAudit, type CompanyAssessmentEntry, type CompanyAssessmentProfile, type CompanyScore,
} from './companyAssessment';
import { COMPANY_RECORDS, TRANSFER_LOCKS } from './companyTransfer';

export const COMPANY_ASSESSMENT_INBOX='lmsPrivateSiteTalentCompanyAssessmentInbox';
const SLOTS=7;
const BANGKOK_OFFSET=7*3_600_000;
const DAY_MS=86_400_000;
const INBOX_DAILY_LIMIT=50;
const CLAIMED_CODE_DAILY_LIMIT=3;
const QUEUE_LIMIT=60;
const PROFILE_HISTORY_LIMIT=30;
type Decision='APPROVE'|'REJECT';
type CloseReceipt={decision:Decision; reviewer:string; reviewFingerprint:string};
type Claim={
  claimId:string; workerCode:string; proposerEmployeeCode:string; skills:CompanyScore; note:string;
  bindingDigest:string; submittedAt:Timestamp;
}&Partial<CloseReceipt>;
type Bucket={day:number;total:number;claims:Record<string,Claim>};
const claimIdIs=(x:unknown):x is string=>typeof x==='string'&&/^[0-6]_[a-f0-9-]{36}$/.test(x);
// The canonical LMS employeeId has no normalized/case-folded field. Preserve the
// exact trimmed identifier; Unicode normalization could bind a different person.
const wireCode=(v:unknown)=>{
  if(typeof v!=='string'||v.length>64||/[\p{Cc}\p{Cf}]/u.test(v))throw bad();
  return v.trim();
};
const dateKey=(v:Date)=>Math.floor((v.getTime()+BANGKOK_OFFSET)/DAY_MS);
const generic=()=>({received:true as const});
const bad=()=>new AppError('กรุณาตรวจสอบข้อมูลข้อเสนอประเมิน',400);
const denied=()=>new AppError('ไม่มีสิทธิ์ตรวจข้อเสนอในโครงการนี้',403);
const unavailable=()=>new AppError('ยืนยันรายการเดิมหรือพนักงานไม่ได้ กรุณาตรวจสอบหรือขอให้ส่งใหม่',409);
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const keys=(v:object,list:readonly string[])=>Object.keys(v).every(k=>list.includes(k));
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const bucketRef=(db:Firestore,projectId:string,slot:number)=>db.collection(COMPANY_ASSESSMENT_INBOX).doc(projectId).collection('days').doc(String(slot));
const acceptedBucket=(b:Bucket|undefined,day:number)=>!!b&&Number.isSafeInteger(b.day)&&b.day<=day&&day-b.day<SLOTS&&obj(b.claims);
const chronological=(a:Timestamp,b:Timestamp)=>a.seconds-b.seconds||a.nanoseconds-b.nanoseconds;
const time=(t:unknown):t is Timestamp=>!!t&&typeof (t as Timestamp).toDate==='function'&&
  Number.isSafeInteger((t as Timestamp).seconds)&&Number.isInteger((t as Timestamp).nanoseconds);
const openClaim=(c:Claim)=>!c.decision&&time(c.submittedAt);
const textTime=(c:Claim)=>c.submittedAt.toDate().toISOString();
const summary=(c:Claim)=>({claimId:c.claimId,workerCode:c.workerCode,proposerEmployeeCode:c.proposerEmployeeCode,
  skills:c.skills,note:c.note,submittedAt:textTime(c)});

/** Blind guest ingress. Only the chosen project's activity and this private
 * ring are read; no worker lookup, assessment-profile read, queue/hold or worker write. */
export async function submitGuestCompanyAssessment(db:Firestore,input:unknown,now=new Date()){
  if(!obj(input)||input.action!=='submit'||!validAccountAdminId(input.projectId)||
    !keys(input,['action','projectId','workerCode','proposerEmployeeCode','skills','note']))throw bad();
  const projectId=input.projectId;
  const workerCode=wireCode(input.workerCode),proposerEmployeeCode=wireCode(input.proposerEmployeeCode);
  if(!workerCode||!proposerEmployeeCode)throw bad();
  const skills=parseCompanyAssessmentScores(input.skills,false);
  if(!skills)throw bad();
  const note=parseCompanyAssessmentText(input.note,300);
  const bindingDigest=hash([workerCode,proposerEmployeeCode,skills,note]);
  const day=dateKey(now),slot=day%SLOTS;
  const claimId=slot+'_'+randomUUID();
  await db.runTransaction(async tx=>{
    const project=await tx.get(db.collection('Project').doc(projectId));
    if(!activeAssessmentProject(project))return;
    const ref=bucketRef(db,projectId,slot), snap=await tx.get(ref);
    const previous=snap.data() as Bucket|undefined;
    // Future buckets cannot be overwritten by a delayed request near midnight.
    if(previous&&previous.day>day)return;
    const current=previous?.day===day?previous:{day,total:0,claims:{}};
    if(!Number.isSafeInteger(current.total)||current.total<0||!obj(current.claims)||
        current.total>=INBOX_DAILY_LIMIT)return;
    const existing=Object.values(current.claims);
    if(existing.some(c=>c.bindingDigest===bindingDigest)||
        existing.filter(c=>c.workerCode===workerCode).length>=CLAIMED_CODE_DAILY_LIMIT)return;
    const claim={claimId,workerCode,proposerEmployeeCode,skills,note,bindingDigest,submittedAt:FieldValue.serverTimestamp()};
    tx.set(ref,{day,total:current.total+1,claims:{...current.claims,[claimId]:claim}});
  });
  return generic();
}

async function candidateForClaim(db:Firestore,tx:Transaction,projectId:string,claim:Claim){
  const roster=db.collection(COMPANY_RECORDS);
  // Exact equality and explicit history check: no fuzzy names, guesses or auto-binding.
  const [matches,aliases]=await Promise.all([
    tx.get(roster.where('employeeId','==',claim.workerCode).limit(2)),
    tx.get(roster.where('idHistory','array-contains',claim.workerCode).limit(2)),
  ]);
  if(matches.size!==1)return null;
  const row=matches.docs[0];
  if(!validAccountAdminId(row.id)||aliases.docs.some(h=>h.id!==row.id)||
      !activeAssessmentWorker(row)||row.get('projectLocationId')!==projectId||
      !row.createTime||!row.updateTime||!time(claim.submittedAt)||
      chronological(row.createTime,claim.submittedAt)>0||chronological(row.updateTime,claim.submittedAt)>0)return null;
  const ref=assessmentInstance(db,row);
  if(!ref)return null;
  const [profile,hold]=await tx.getAll(ref,db.collection(TRANSFER_LOCKS).doc(row.id));
  if(hold.exists)return null;
  const state=(profile.data() as CompanyAssessmentProfile|undefined)??emptyCompanyAssessmentProfile();
  // A signed-in proposal stays independent. Don't overwrite or implicitly close it.
  if(state.pending)return null;
  const worker={workerId:row.id,projectId,code:claim.workerCode,
    name:typeof row.get('name')==='string'?row.get('name') as string:'',
    position:typeof row.get('skillId')==='string'?row.get('skillId') as string:'',
    workerVersion:assessmentDocumentVersion(row.updateTime),revision:state.revision,skills:state.skills};
  return {ref,state,worker};
}

/** Authoritative staff moderation. No scope or identity supplied by an anonymous
 * caller grants access. Approval must explicitly bind a current worker with continuity. */
export async function triageGuestCompanyAssessment(db:Firestore,uid:string,input:unknown,now=new Date()){
  if(!obj(input)||!validAccountAdminId(uid)||!validAccountAdminId(input.projectId))throw bad();
  const day=dateKey(now),projectId=input.projectId;
  const project=db.collection('Project').doc(projectId), user=db.collection('users').doc(uid);
  const action=input.action;
  if(action==='queue'){
    if(!keys(input,['action','projectId']))throw bad();
    return db.runTransaction(async tx=>{
      const [profile,site]=await tx.getAll(user,project);
      if(!activeAssessmentProject(site)||!companyAssessmentPermissions(uid,profile.data(),projectId).canDecide)throw denied();
      const buckets=await tx.getAll(...Array.from({length:SLOTS},(_,slot)=>bucketRef(db,projectId,slot)));
      const all=buckets.flatMap(doc=>{
        const bucket=doc.data() as Bucket|undefined;
        return acceptedBucket(bucket,day)&&bucket ? Object.values(bucket.claims).filter(openClaim) : [];
      }).sort((a,b)=>chronological(b.submittedAt,a.submittedAt));
      return {claims:all.slice(0,QUEUE_LIMIT).map(summary),truncated:all.length>QUEUE_LIMIT};
    });
  }
  if((action!=='candidate'&&action!=='decide')||!claimIdIs(input.claimId))throw bad();
  const id=input.claimId, base=['action','projectId','claimId'], decision=input.decision;
  const params=action==='candidate'||decision==='REJECT'?base: [...base,'workerId','workerVersion','revision','confirmIdentity','skills'];
  if(!keys(input,action==='decide'?[...params,'decision']:params))throw bad();
  if(action==='decide'&&decision!=='APPROVE'&&decision!=='REJECT')throw bad();
  if(decision==='APPROVE'&&(!validAccountAdminId(input.workerId)||input.confirmIdentity!==true||
      typeof input.revision!=='number'||!Number.isSafeInteger(input.revision)||input.revision<0||
      typeof input.workerVersion!=='string'||!/^\d{1,13}:\d{1,9}$/.test(input.workerVersion)))throw bad();
  const scores=decision==='APPROVE'?parseCompanyAssessmentScores(input.skills,true):undefined;
  const fingerprint=hash([decision,input.workerId??null,input.workerVersion??null,input.revision??null,scores??null]);
  const at=now.toISOString();
  const ref=bucketRef(db,projectId,Number(id[0]));
  return db.runTransaction(async tx=>{
    const [profile,site,stored]=await tx.getAll(user,project,ref);
    if(!activeAssessmentProject(site)||!companyAssessmentPermissions(uid,profile.data(),projectId).canDecide)throw denied();
    const bucket=stored.data() as Bucket|undefined;
    const claim=acceptedBucket(bucket,day)?bucket?.claims[id]:undefined;
    if(action==='candidate'){
      if(!claim||!openClaim(claim))return {worker:null};
      const candidate=await candidateForClaim(db,tx,projectId,claim);
      return {worker:candidate?.worker??null};
    }
    if(!bucket||!claim)throw unavailable();
    if(claim.decision){
      if(claim.decision===decision&&claim.reviewer===uid&&claim.reviewFingerprint===fingerprint)return {decision};
      throw unavailable();
    }
    if(!openClaim(claim)||(decision!=='APPROVE'&&decision!=='REJECT'))throw unavailable();
    if(decision==='APPROVE'){
      const match=await candidateForClaim(db,tx,projectId,claim);
      if(!match||match.worker.workerId!==input.workerId||match.worker.workerVersion!==input.workerVersion||
          match.state.revision!==input.revision)throw unavailable();
      if(scores&&Object.keys(scores).some(k=>!Object.prototype.hasOwnProperty.call(claim.skills,k)))throw bad();
      const applied=scores??claim.skills;
      const entry:CompanyAssessmentEntry={proposalId:id,projectId,decision,skills:applied,note:claim.note,
        reviewNote:'',proposedAt:textTime(claim),decidedAt:at};
      const audit:CompanyAssessmentAudit & { source:'GUEST_INBOX'; unverified:true }={...entry,reviewer:uid,proposer:'GUEST_INBOX',
        proposerEmployeeCode:claim.proposerEmployeeCode,before:match.state.skills,submittedSkills:claim.skills,
        source:'GUEST_INBOX',unverified:true};
      const next:CompanyAssessmentProfile={skills:{...match.state.skills,...applied},revision:match.state.revision+1,
        pending:null,history:[entry,...match.state.history].slice(0,PROFILE_HISTORY_LIMIT)};
      tx.create(match.ref.collection('reviewAudit').doc(id),audit);
      tx.set(match.ref,next);
    }
    const closed:Claim={...claim,decision,reviewer:uid,reviewFingerprint:fingerprint};
    tx.set(ref,{...bucket,claims:{...bucket.claims,[id]:closed}});
    return {decision};
  });
}
