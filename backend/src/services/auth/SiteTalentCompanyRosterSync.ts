import { AppError } from '../../api/middleware/errorHandler';
import { collections } from '../../config/collections';
import { db } from '../../config/firebase';
import { validSiteTalentProjectId } from '../projectService';
import { projectCompanyRoster, readSiteTalentCompanyRoster } from './SiteTalentCompanyRoster';
import { requireSiteTalentActiveMasterProject } from './SiteTalentProjects';
import { readRosterSyncCore, syncCursor, syncHead, type RosterSyncManifest } from './SiteTalentRosterSyncCore';
import { companyWorkerKey } from './SiteTalentCompanyPhotos';
import { freshSyncPortraits, portraitMembers } from './SiteTalentRosterSyncPortraits';
import { rosterJournalProjects, rosterJournalWritesEnabled } from './SiteTalentRosterJournal';

const collection='lmsPrivateSiteTalentRosterRevisions';
const fields=['projectLocationId','employeeId','name','skillId','isActive'] as const;
const maxRows=1000;
const readEnabled=(projectId:string)=>process.env.LMS_SITETALENT_ROSTER_SYNC_ENABLED==='true'&&rosterJournalWritesEnabled()&&
  process.env.LMS_SITETALENT_EXACT_COMPANY_ROSTER_ENABLED==='true'&&rosterJournalProjects().has(projectId);

/** This route receives no device-cached roster payload, only a candidate cursor.
 * Require the individual LMS session and exact active project before and after
 * the atomic read. Neither the rollout switch nor a cursor grants access. */
export async function readSiteTalentCompanyRosterSync(token:string,input:unknown){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2)throw new AppError('Invalid roster sync request',400);
  const body=input as {projectId?:unknown;cursor?:unknown};
  if(!validSiteTalentProjectId(body.projectId))throw new AppError('Invalid project ID',400);
  const base=body.cursor===null?null:syncCursor(body.cursor);
  if(body.cursor!==null&&!base)throw new AppError('Invalid roster cursor',400);
  const projectId=await requireSiteTalentActiveMasterProject(token,body.projectId);
  const withPhotos=Boolean(process.env.LMS_SITETALENT_PROJECT_STATUS_WORKLOAD_SUBJECT);
  // Keep the independent portrait bridge off until the read-cost and safety
  // checks are proven. A fallback retains the existing live photo behavior.
  if(!readEnabled(projectId)||(withPhotos&&process.env.LMS_SITETALENT_ROSTER_SYNC_PORTRAITS_ENABLED!=='true')){
    const live=await readSiteTalentCompanyRoster(token,{projectId});
    await requireSiteTalentActiveMasterProject(token,projectId);
    return {kind:'live' as const,...live};
  }

  const ref=db.collection(collection).doc(projectId);
  const raw=collections.dailyContractors.withConverter(null);
  const result=await db.runTransaction(async(tx)=>{
    const head=await tx.get(ref);
    const known=syncHead(head.data());
    let members=known?.manifest?portraitMembers(head.get('portraitMembers'),known.manifest.count):null;
    let next: RosterSyncManifest|undefined;
    let revoke=false;
    let collected=false;
    const reply=await readRosterSyncCore({
      head:async()=>withPhotos&&!members?{...head.data(),manifest:undefined}:head.data(),
      workers:async()=>{
        const found=await tx.get(raw.where('projectLocationId','==',projectId).select(...fields).limit(maxRows+1));
        if(found.size>maxRows)throw new AppError('Company roster exceeds supported size',413);
        const workers=projectCompanyRoster(found.docs.map(row=>({...row.data(),id:row.id})),[projectId]);
        const valid=new Set(workers.map(worker=>worker.id));
        members=portraitMembers(found.docs.filter(row=>valid.has(row.id))
          .map(row=>({id:row.id,key:companyWorkerKey(row.createTime)})),workers.length);
        collected=true;
        return workers;
      },
      history:async(from,to)=>{
        const history=await tx.get(ref.collection('changes').where('revision','>',from)
          .where('revision','<=',to).orderBy('revision').limit(51));
        return history.docs.map(row=>row.data());
      },
      changed:async(ids)=>{
        const docs=await tx.getAll(...ids.map(id=>raw.doc(id)),{fieldMask:[...fields]});
        return projectCompanyRoster(docs.flatMap(row=>row.exists?[{...row.data(),id:row.id}]:[]),[projectId]);
      },
      remember:(manifest:RosterSyncManifest)=>{next=manifest;},
      invalidate:()=>{revoke=true;},
    },projectId,base);
    const portraits=withPhotos&&members?await freshSyncPortraits(tx,raw,projectId,members):null;
    if(withPhotos&&(!portraits||(reply.kind==='live'&&!collected)))throw new AppError('Portrait metadata unavailable',503);
    // Do every read before staging writes; the private memo never stores names,
    // codes, amounts, images or pending status.
    if(revoke)tx.set(ref,{authoritative:false},{merge:true});
    if(next)tx.set(ref,{manifest:next,portraitMembers:members},{merge:true});
    if(reply.kind==='live'&&portraits){
      const byId=new Map(portraits.map(p=>[p.id,p]));
      return {...reply,workers:reply.workers.map(w=>({...w,...byId.get(w.id)}))};
    }
    return reply.kind!=='live'&&portraits?{...reply,portraits}:reply;
  });
  await requireSiteTalentActiveMasterProject(token,projectId);
  if(!readEnabled(projectId))throw new AppError('SiteTalent roster sync unavailable',503);
  return result;
}
