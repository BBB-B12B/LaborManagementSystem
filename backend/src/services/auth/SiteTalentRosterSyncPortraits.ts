import { FieldPath, type CollectionReference, type Transaction } from 'firebase-admin/firestore';
import { db } from '../../config/firebase';
import { companyWorkerKey } from './SiteTalentCompanyPhotos';

export type RosterPortraitMember={id:string;key:string};
export type RosterPortraitMeta={id:string;portraitVersion?:string;photoPending?:true};
const id=(v:unknown):v is string=>typeof v==='string'&&/^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/.test(v);
const fieldKey=(v:unknown):v is string=>typeof v==='string'&&/^\d{1,12}:\d{1,9}$/.test(v);

export function portraitMembers(input:unknown,count:number):RosterPortraitMember[]|null {
  if(!Array.isArray(input)||input.length!==count||input.length>1000)return null;
  const ids=new Set<string>(),result:RosterPortraitMember[]=[];
  for(const x of input){
    if(!x||typeof x!=='object'||!id(x.id)||!fieldKey(x.key)||ids.has(x.id))return null;
    ids.add(x.id);result.push({id:x.id,key:x.key});
  }
  return result;
}

/** Read review metadata outside device persistence. Manifest membership is bound to the
 * same trusted generation/revision as roster fields; creation keys block stale media
 * for reused IDs. Only pending matches need canonical worker revision reads. */
export async function freshSyncPortraits(tx:Transaction, raw:CollectionReference, projectId:string,members:readonly RosterPortraitMember[]) {
  const records=db.collection('lmsPrivateSiteTalentCompanyPhotos');
  const allowed=new Map(members.map(m=>[m.id,m.key]));
  const output=new Map<string,RosterPortraitMeta>();
  const pending=new Map<string,string>();
  for(let i=0;i<members.length;i+=30){
    const part=members.slice(i,i+30).map(m=>m.id);
    const cards=await tx.get(records.where(FieldPath.documentId(),'in',part)
      .select('workerKey','version','pendingProjectId','pendingWorkerRevision'));
    for(const card of cards.docs){
      const record=card.data();
      if(record.workerKey!==allowed.get(card.id))continue;
      if(id(record.version))output.set(card.id,{id:card.id,portraitVersion:record.version});
      if(record.pendingProjectId===projectId&&fieldKey(record.pendingWorkerRevision))pending.set(card.id,record.pendingWorkerRevision);
    }
  }
  const ids=[...pending.keys()];
  for(let i=0;i<ids.length;i+=50){
    const docs=await tx.getAll(...ids.slice(i,i+50).map(id=>raw.doc(id)),{fieldMask:['projectLocationId','isActive','isDeleted']});
    for(const worker of docs){
      if(!worker.exists||worker.get('projectLocationId')!==projectId||worker.get('isActive')===false||worker.get('isDeleted')===true||
        companyWorkerKey(worker.createTime)!==allowed.get(worker.id)||companyWorkerKey(worker.updateTime)!==pending.get(worker.id))continue;
      output.set(worker.id,{...(output.get(worker.id)??{id:worker.id}),photoPending:true});
    }
  }
  return [...output.values()];
}
