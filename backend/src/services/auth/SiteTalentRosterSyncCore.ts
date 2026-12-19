import { createHash } from 'node:crypto';
import { MAX_DELTA_REVISIONS, planRosterRead } from './SiteTalentRosterReadPlan';

export type RosterSyncCursor={generation:string;revision:number};
export type RosterSyncRow={id:string;projectId:string;code:string;name:string;position:string;active:boolean};
export type RosterSyncManifest={generation:string;revision:number;digest:string;count:number};
export type RosterSyncState={cursor:RosterSyncCursor;manifest:RosterSyncManifest|null};
export type RosterSyncStore={
  head():Promise<unknown>;
  history(from:number,to:number):Promise<readonly unknown[]>;
  workers():Promise<RosterSyncRow[]>;
  changed(ids:readonly string[]):Promise<RosterSyncRow[]>;
  remember(manifest:RosterSyncManifest):void;
  invalidate():void;
};
type SyncResult=
  | {kind:'live';workers:RosterSyncRow[]}
  | {kind:'snapshot';cursor:RosterSyncCursor;digest:string;workers:RosterSyncRow[];portraits:[]}
  | {kind:'delta';base:RosterSyncCursor;cursor:RosterSyncCursor;digest:string;upserts:RosterSyncRow[];removes:string[];portraits:[]}
  | {kind:'unchanged';cursor:RosterSyncCursor;digest:string;portraits:[]};

const id=(v:unknown):v is string=>typeof v==='string'&&/^(?!__.*__$)[a-zA-Z0-9_-]{1,128}$/.test(v);
const rev=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);

export function syncCursor(input:unknown):RosterSyncCursor|null {
  if(!obj(input)||Object.keys(input).length!==2||!id(input.generation)||!rev(input.revision))return null;
  return {generation:input.generation,revision:input.revision};
}
export function syncHead(input:unknown):RosterSyncState|null {
  if(!obj(input)||input.authoritative!==true||!id(input.generation)||!rev(input.revision))return null;
  const m=input.manifest;
  const manifest=obj(m)&&m.generation===input.generation&&m.revision===input.revision&&typeof m.digest==='string'&&/^[a-f0-9]{64}$/.test(m.digest)&&
    rev(m.count)&&m.count<=1000 ? {generation:input.generation,revision:input.revision,digest:m.digest,count:m.count} : null;
  return {cursor:{generation:input.generation,revision:input.revision},manifest};
}
export function stableRosterDigest(rows:readonly RosterSyncRow[]){
  return createHash('sha256').update(JSON.stringify([...rows].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)
    .map(w=>[w.id,w.code,w.name,w.position,w.active])),'utf8').digest('hex');
}
const browserRow=(r:RosterSyncRow,project:string)=>id(r.id)&&r.projectId===project&&
  r.code.trim().length>0&&r.code.length<=128&&r.name.trim().length>0&&r.name.length<=256&&r.position.length<=256;

/** Caller must bind authorization and all reads/writes to a trusted exact-project snapshot.
 * Unknown continuity uses live data, never a stale cursor. */
export async function readRosterSyncCore(store:RosterSyncStore,projectId:string,base:RosterSyncCursor|null):Promise<SyncResult>{
  const state=syncHead(await store.head());
  if(!state)return {kind:'live',workers:await store.workers()};
  const {cursor,manifest}=state;
  const snapshot=async():Promise<SyncResult>=>{
    const workers=await store.workers();
    if(workers.some(w=>!browserRow(w,projectId)))return {kind:'live',workers};
    const digest=stableRosterDigest(workers);
    // Never silently trust a changed snapshot under an unchanged trusted revision.
    if(manifest&&manifest.digest!==digest){
      store.invalidate();
      return {kind:'live',workers};
    }
    if(!manifest)store.remember({generation:cursor.generation,revision:cursor.revision,digest,count:workers.length});
    return {kind:'snapshot',cursor,digest,workers,portraits:[]};
  };
  if(!manifest||!base||base.generation!==cursor.generation||base.revision>cursor.revision)return snapshot();
  const distance=cursor.revision-base.revision;
  if(distance===0)return {kind:'unchanged',cursor,digest:manifest.digest,portraits:[]};
  // Avoid reading an expensive journal where the canonical snapshot is cheaper.
  // Up to two IDs per event. Assume both could require reads; don't read an extra count query.
  if(distance>MAX_DELTA_REVISIONS || 3*distance>=Math.max(manifest.count,1))return snapshot();
  const plan=planRosterRead(projectId,base.revision,cursor.revision,await store.history(base.revision,cursor.revision));
  if(plan.kind!=='delta')return snapshot();
  const requested=plan.changes.filter(x=>x.kind==='upsert').map(x=>x.id);
  const upserts=requested.length ? await store.changed(requested) : [];
  if(upserts.some(w=>!browserRow(w,projectId)))return snapshot();
  const found=new Set(upserts.map(w=>w.id));
  const removes=plan.changes.filter(w=>w.kind==='remove'||!found.has(w.id)).map(w=>w.id);
  return {kind:'delta',base,cursor,digest:manifest.digest,upserts,removes,portraits:[]};
}
