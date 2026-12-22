/** Canonical roster change planner. Pure and deliberately not wired to production
 * until every roster-visible writer can commit the plan atomically with its write. */
export type RosterInput = {
  id: string;
  projectLocationId?: unknown; employeeId?: unknown; name?: unknown;
  skillId?: unknown; isActive?: unknown; isDeleted?: unknown;
};
export type RosterRow = {id:string;projectId:string;code:string;name:string;position:string;active:boolean};
export type RosterOp = {projectId:string;kind:'remove';id:string} | {projectId:string;kind:'upsert';row:RosterRow};
export type JournalBatch = {revision:number; ops:readonly RosterOp[]};
const id = (s:unknown): s is string => typeof s==='string' && /^(?!__.*__$)[a-zA-Z0-9_-]{1,128}$/.test(s);

export function rosterRow(input: RosterInput | null): RosterRow | null {
  if (!input||!id(input.id)||!id(input.projectLocationId)||typeof input.employeeId!=='string'||
      !input.employeeId.trim()||typeof input.name!=='string'||!input.name.trim()) return null;
  return {id:input.id,projectId:input.projectLocationId,code:input.employeeId,name:input.name,
    position:typeof input.skillId==='string'?input.skillId:'',active:input.isActive!==false};
}

export function rosterChanges(before: RosterInput|null, after: RosterInput|null): RosterOp[] {
  const old=rosterRow(before), next=rosterRow(after);
  if (JSON.stringify(old)===JSON.stringify(next)) return [];
  const ops:RosterOp[]=[];
  if (old&&(!next||old.projectId!==next.projectId||old.id!==next.id)) ops.push({projectId:old.projectId,kind:'remove',id:old.id});
  if (next) ops.push({projectId:next.projectId,kind:'upsert',row:next});
  return ops;
}

/** Only use batches from a currently authorized exact project. A stale cursor,
 * any revision gap or mixed scope returns reset; never infer “unchanged” from a gap. */
export function applyRosterJournal(projectId:string, local:{revision:number;rows:readonly RosterRow[]},
  head:number, batches:readonly JournalBatch[]) {
  const reset={mode:'reset'} as const;
  const rev=(v:number)=>Number.isSafeInteger(v)&&v>=0;
  if (!id(projectId)||!rev(head)||!rev(local.revision)||local.revision>head||
      batches.length!==head-local.revision||
      local.rows.some(row=>row.projectId!==projectId)||new Set(local.rows.map(row=>row.id)).size!==local.rows.length) return reset;
  const map=new Map(local.rows.map(row=>[row.id,row]));
  let expected=local.revision;
  for (const batch of batches) {
    if (batch.revision!==++expected||!batch.ops.length) return reset;
    for (const op of batch.ops) {
      if (op.projectId!==projectId || (op.kind==='upsert' && op.row.projectId!==projectId)) return reset;
      if (op.kind==='upsert') map.set(op.row.id,op.row);
      else map.delete(op.id);
    }
  }
  return {mode:'ready',revision:head,rows:[...map.values()]} as const;
}
