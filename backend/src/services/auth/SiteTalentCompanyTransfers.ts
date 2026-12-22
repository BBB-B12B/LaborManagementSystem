import { db } from '../../config/firebase';
import { AppError } from '../../api/middleware/errorHandler';
import { siteTalentProjectsEnabled,validSiteTalentProjectId } from '../projectService';
import { COMPANY_RECORDS, TRANSFER_ORDERS, TransferConflict,
  requestTransfer,decideTransfer,type TransferOrder } from '../siteTalent/companyTransfer';
import { companyTransferFirestore } from '../siteTalent/companyTransferFirestore';
import { companyTransferPilotProjects,touchesCompanyTransferPilot } from '../siteTalent/companyTransferPilot';
import { readSiteTalentScope } from './SiteTalentIdentity';

const bad=()=>new AppError('ข้อมูลใบโอนไม่ถูกต้อง',400);
const denied=()=>new AppError('ไม่มีสิทธิ์จัดการใบโอนโครงการนี้',403);
const active='กำลังดำเนินการอยู่';
const listLimit=80;
const obj=(x:unknown):x is Record<string,unknown>=>Boolean(x&&typeof x==='object'&&!Array.isArray(x));
const exact=(x:Record<string,unknown>,keys:string[])=>Object.keys(x).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(x,k));
const rosterActive=(x:Record<string,unknown>)=>x.isDeleted!==true&&x.isActive!==false;
const uidIn=(key:string,uid:string)=>(process.env[key]??'').split(',').map(x=>x.trim()).includes(uid);

export function companyTransferAllowed(uid:string,site:string,profile:unknown):boolean{
  if(!obj(profile)||profile.isActive!==true||profile.isDeleted===true)return false;
  if(profile.roleId==='MD')return uidIn('LMS_SITETALENT_OWNER_UIDS',uid);
  if(profile.roleId==='GOD')return uidIn('LMS_SITETALENT_GOD_UIDS',uid);
  return profile.roleId==='AM'&&Array.isArray(profile.projectLocationIds)&&profile.projectLocationIds.includes(site);
}

export const companyTransfersEnabled=()=>companyTransferPilotProjects().size>0&&
  process.env.LMS_SITETALENT_MASTER_CATALOG_ENABLED==='true'&&
  (siteTalentProjectsEnabled()||process.env.LMS_SITETALENT_PARALLEL_PROJECT_READ_ENABLED==='true');

export async function companyTransfers(token:string,input:unknown){
  if(!companyTransfersEnabled())throw new AppError('ยังไม่เปิดระบบโอนแรงงานบริษัท',404);
  if(!obj(input))throw bad();
  const pilot=companyTransferPilotProjects();
  const session=await readSiteTalentScope(token);
  const profile={...session,isActive:true};
  const activeSites=async()=>{
    const rows=await db.collection('Project').where('status','==',active).select('projectName','isActive').limit(201).get();
    if(rows.size>200)throw new AppError('รายการโครงการไม่พร้อม',503);
    return rows.docs.filter(x=>x.get('isActive')!==false&&validSiteTalentProjectId(x.id)&&typeof x.get('projectName')==='string')
      .map(x=>({id:x.id,name:String(x.get('projectName')).slice(0,160)}));
  };
  if(input.action==='scope'&&exact(input,['action'])){
    if(session.roleId==='FM'||(session.roleId!=='AM'&&!companyTransferAllowed(session.uid,'unused',profile)))throw denied();
    const sites=(await activeSites()).sort((a,b)=>a.name.localeCompare(b.name,'th'));
    const managed=sites.filter(s=>companyTransferAllowed(session.uid,s.id,profile));
    return {managed,destinations:managed.length?sites:[],pilotProjects:[...pilot]};
  }
  if((input.action==='queue'||input.action==='roster')&&exact(input,['action','projectId'])){
    const id=input.projectId;
    if(!validSiteTalentProjectId(id))throw bad();
    if(!companyTransferAllowed(session.uid,id,profile))throw denied();
    const project=await db.collection('Project').doc(id).get();
    if(project.get('status')!==active||project.get('isActive')===false)throw denied();
    if(input.action==='roster'){
      const rows=await db.collection(COMPANY_RECORDS).where('projectLocationId','==',id)
        .select('employeeId','name','skillId','isActive','isDeleted').limit(1001).get();
      if(rows.size>1000)throw new AppError('ทะเบียนมีรายการเกินขนาดที่รองรับ',409);
      return {workers:rows.docs.flatMap(doc=>{
        const r=doc.data();
        return rosterActive(r)&&typeof r.employeeId==='string'&&typeof r.name==='string'?
          [{id:doc.id,code:r.employeeId,name:r.name,position:typeof r.skillId==='string'?r.skillId:''}]:[];
      }).sort((a,b)=>a.name.localeCompare(b.name,'th'))};
    }
    const ref=db.collection(TRANSFER_ORDERS);
    // Do not expose arbitrary old orders or internal fields. Bounded pending queue only.
    const [from,to]=await Promise.all([ref.where('source','==',id).where('status','==','PENDING').limit(listLimit+1).get(),
      ref.where('destination','==',id).where('status','==','PENDING').limit(listLimit+1).get()]);
    if(from.size>listLimit||to.size>listLimit)throw new AppError('คิวใบโอนเกินขนาดที่รองรับ',409);
    const wire=(doc:FirebaseFirestore.QueryDocumentSnapshot)=>{
      const {source,destination,reason,members}=doc.data() as TransferOrder;
      return {id:doc.id,source,destination,reason,codes:members.map(w=>w.employeeId)};
    };
    return {outgoing:from.docs.map(wire),incoming:to.docs.map(wire)};
  }
  try{
    const run=companyTransferFirestore(db,companyTransferAllowed);
    if(input.action==='request'&&exact(input,['action','orderId','source','destination','reason','workerIds'])){
      const {orderId,source,destination,reason,workerIds}=input;
      if(!validSiteTalentProjectId(orderId)||!validSiteTalentProjectId(source)||!validSiteTalentProjectId(destination)||
        !Array.isArray(workerIds)||workerIds.length<1||workerIds.length>30||!workerIds.every(validSiteTalentProjectId)||
        new Set(workerIds).size!==workerIds.length||typeof reason!=='string'||!reason.trim()||reason.trim().length>400)throw bad();
      if(!companyTransferAllowed(session.uid,source,profile)||!touchesCompanyTransferPilot(pilot,source,destination))throw denied();
      const docs=await db.getAll(...workerIds.map(id=>db.collection(COMPANY_RECORDS).doc(id)),
        {fieldMask:['employeeId','projectLocationId','isActive','isDeleted']});
      const members=docs.map(doc=>{
        const raw=doc.data();
        if(!raw||typeof raw.employeeId!=='string'||!rosterActive(raw)||raw.projectLocationId!==source)throw new AppError('รายชื่อเปลี่ยนแล้ว กรุณาโหลดใหม่',409);
        return {docId:doc.id,employeeId:raw.employeeId};
      });
      return await requestTransfer(run,{id:session.uid,allowedLmsSites:[source]},{orderId,source,destination,reason,members});
    }
    if(input.action==='decide'&&exact(input,['action','orderId','projectId','decision'])){
      const {orderId,projectId,decision}=input;
      if(!validSiteTalentProjectId(orderId)||!validSiteTalentProjectId(projectId)||(decision!=='ACCEPT'&&decision!=='REJECT'&&decision!=='CANCEL'))throw bad();
      if(!companyTransferAllowed(session.uid,projectId,profile))throw denied();
      return await decideTransfer(run,{id:session.uid,allowedLmsSites:[projectId]},orderId,decision, pilot);
    }
    throw bad();
  }catch(error){
    if(error instanceof TransferConflict){
      if(error.code==='BAD_INPUT')throw bad();
      if(error.code==='FORBIDDEN'||error.code==='NOT_FOUND')throw denied();
      throw new AppError('ยังดำเนินการไม่ได้ รายชื่ออาจเปลี่ยน หรือมีรูปหรือผลประเมินค้างตรวจ กรุณาตรวจสอบที่ต้นทาง',409);
    }
    throw error;
  }
}
