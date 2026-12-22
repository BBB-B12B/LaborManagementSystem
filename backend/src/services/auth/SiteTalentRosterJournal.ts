import { FieldValue } from 'firebase-admin/firestore';
import type { Firestore, Transaction, DocumentReference } from 'firebase-admin/firestore';
import { rosterChanges, type RosterInput } from './SiteTalentRosterChanges';
import { guardRosterAssessmentChange } from '../siteTalent/companyAssessment';

export const rosterJournalWritesEnabled=()=>process.env.LMS_SITETALENT_ROSTER_JOURNAL_WRITES==='true';
export function rosterJournalProjects():ReadonlySet<string> {
  const requested=(process.env.LMS_SITETALENT_ROSTER_SYNC_PROJECTS??'').split(',').map(value=>value.trim()).filter(Boolean);
  return new Set(requested.length<=4 && requested.every(value=>/^(?!__.*__$)[a-zA-Z0-9_-]{1,128}$/.test(value)) ? requested : []);
}
const ROOT='lmsPrivateSiteTalentRosterRevisions';
export type JournalIdentityChange={id:string;kind:'upsert'|'remove'};

export function journalIdentityChanges(before:RosterInput|null,after:RosterInput|null) {
  const projects=new Map<string,JournalIdentityChange[]>();
  for(const op of rosterChanges(before,after)){
    const item=op.kind==='remove'?{kind:'remove' as const,id:op.id}:{kind:'upsert' as const,id:op.row.id};
    const list=projects.get(op.projectId)??[];
    list.push(item);
    projects.set(op.projectId,list);
  }
  return [...projects].sort(([a],[b])=>a.localeCompare(b));
}

export async function stageRosterJournal(db:Firestore,tx:Transaction,before:RosterInput|null,after:RosterInput|null, projects?:ReadonlySet<string>) {
  return stageRosterJournalBatch(db,tx,[{before,after}],projects);
}

/** One or two IDs per event preserves the deployed delta reader contract. */
export async function stageRosterJournalBatch(db:Firestore,tx:Transaction,changes:readonly {
  before:RosterInput|null;after:RosterInput|null;
}[],projects?:ReadonlySet<string>) {
  const grouped=new Map<string,JournalIdentityChange[]>();
  for(const {before,after} of changes) for(const [id,items] of journalIdentityChanges(before,after)){
    if(projects&&!projects.has(id))continue;
    const list=grouped.get(id)??[];
    list.push(...items);
    grouped.set(id,list);
  }
  const targets=[...grouped].map(([projectId,items])=>({projectId,items,ref:db.collection(ROOT).doc(projectId)}));
  if(!targets.length)return;
  const current=await tx.getAll(...targets.map(target=>target.ref));
  targets.forEach(({projectId,items,ref},i)=>{
    const previous=current[i].exists?current[i].get('revision'):0;
    const count=Math.ceil(items.length/2);
    if(!Number.isSafeInteger(previous)||previous<0||previous>Number.MAX_SAFE_INTEGER-count) throw new Error('Invalid roster revision');
    tx.set(ref,{revision:previous+count,updatedAt:FieldValue.serverTimestamp()},{merge:true});
    for(let cursor=0;cursor<items.length;cursor+=2){
      const revision=previous+1+cursor/2;
      tx.create(ref.collection('changes').doc(String(revision).padStart(16,'0')),
        {projectId,revision,items:items.slice(cursor,cursor+2),at:FieldValue.serverTimestamp()});
    }
  });
}

/** Native write integration only. The feature is off by default and nobody reads
 * the journal yet. No partial journal may be treated as a production cache cursor. */
export async function commitNativeRosterChange<T>(
  db:Firestore, ref:DocumentReference<T>, plan:(before:Record<string,unknown>|undefined)=>{after:RosterInput|null;write:(tx:Transaction)=>void;changed:boolean},
  journal=true,
){
  const raw=ref.withConverter(null);
  return db.runTransaction(async tx=>{
    const before=await tx.get(raw);
    const prior=before.data();
    const edit=plan(prior);
    if(!edit.changed)return false;
    // Same transaction as the native edit/import/archive, so a concurrent
    // company proposal cannot be stranded by an assignment or status change.
    await guardRosterAssessmentChange(db,tx,before,edit.after);
    // The converter falls back from projectLocationId to legacy projectLocationIds.
    // The canonical SiteTalent query uses the raw singular field, so plan using it.
    if(journal)await stageRosterJournal(db,tx,prior?{...prior,id:ref.id}:null,edit.after,rosterJournalProjects());
    edit.write(tx);
    return true;
  });
}
