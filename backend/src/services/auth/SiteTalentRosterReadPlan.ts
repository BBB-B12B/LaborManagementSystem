import type { JournalIdentityChange } from './SiteTalentRosterJournal';

const key=(v:unknown):v is string=>typeof v==='string'&&/^(?!__.*__$)[a-zA-Z0-9_-]{1,128}$/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
export const MAX_DELTA_REVISIONS=50;

export type Plan={kind:'refresh'}|{kind:'unchanged'}|{kind:'delta';changes:JournalIdentityChange[]};

/** Pure read preflight. Validation of the current LMS session, exact project and
 * active epoch belongs to the caller and must precede any lookup. A reset fetches
 * one authorized canonical snapshot, never returns saved data. */
export function planRosterRead(projectId:string, from:unknown, head:unknown, batches?:readonly unknown[]):Plan {
  if (!key(projectId)||!version(from)||!version(head)||from>head||head-from>MAX_DELTA_REVISIONS) return {kind:'refresh'};
  if(from===head)return {kind:'unchanged'};
  if(!batches||batches.length!==head-from)return {kind:'refresh'};
  const changes=new Map<string,JournalIdentityChange>();
  for(let i=0;i<batches.length;i++){
    const batch=batches[i] as {projectId?:unknown;revision?:unknown;items?:unknown}|null;
    if(!batch||batch.projectId!==projectId||batch.revision!==from+i+1||!Array.isArray(batch.items)||
      !batch.items.length||batch.items.length>2)return {kind:'refresh'};
    for(const change of batch.items){
      if(!change||!key(change.id)||(change.kind!=='upsert'&&change.kind!=='remove'))return {kind:'refresh'};
      changes.set(change.id,{id:change.id,kind:change.kind});
    }
  }
  return {kind:'delta',changes:[...changes.values()]};
}
