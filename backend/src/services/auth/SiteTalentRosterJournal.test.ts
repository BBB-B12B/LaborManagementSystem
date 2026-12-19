import { beforeEach,afterEach,expect,it,vi } from 'vitest';
import type { Firestore,Transaction,DocumentReference } from 'firebase-admin/firestore';
import { commitNativeRosterChange,journalIdentityChanges,stageRosterJournal,rosterJournalWritesEnabled } from './SiteTalentRosterJournal';
beforeEach(()=>vi.stubEnv('LMS_SITETALENT_ROSTER_SYNC_PROJECTS','P001,P002'));
afterEach(()=>vi.unstubAllEnvs());
const first={id:'one',name:'Synthetic',employeeId:'A1',projectLocationId:'P001',isActive:true};
const moved={...first,projectLocationId:'P002'};
function mockDb(previous:unknown=3){
  const writes:{op:string;path:string;data:unknown}[]=[];
  const path=(key:string):any=>({path:key,id:key.split('/').pop(),withConverter:()=>path(key),
    collection:(group:string)=>({doc:(id:string)=>path(key+'/'+group+'/'+id)})});
  const push=(op:string)=>(ref:{path:string},data:unknown)=>{writes.push({op,path:ref.path,data});};
  const tx={get:async()=>({data:()=>first}),getAll:async(...refs:unknown[])=>{
    if(writes.length)throw Error('read after write');
    return refs.map(()=>({exists:true,get:()=>previous}));
  },set:push('set'),create:push('create'),update:push('update')};
  const db={collection:(name:string)=>({doc:(id:string)=>path(name+'/'+id)}),
    runTransaction:async(fn:(x:unknown)=>Promise<unknown>)=>{
      try{return await fn(tx)}catch(e){writes.length=0;throw e;}
    }};
  return {tx:tx as unknown as Transaction,db:db as unknown as Firestore,ref:path('dailyContractors/one') as DocumentReference,writes};
}
it('does not collect payroll-only changes or put profile data in a journal',()=>{
  const enhanced={...first,wage:999};
  expect(journalIdentityChanges(first,enhanced)).toEqual([]);
  expect(journalIdentityChanges(first,moved)).toEqual([['P001',[{kind:'remove',id:'one'}]],['P002',[{kind:'upsert',id:'one'}]]]);
});
it('stages canonical mutation and both project revisions using one transaction',async()=>{
  const {db,ref,writes}=mockDb();
  expect(await commitNativeRosterChange(db,ref,before=>({after:{...before,...moved},changed:true,
    write:tx=>tx.update(ref,{projectLocationId:'P002'})}))).toBe(true);
  expect(writes.map(w=>w.op)).toEqual(['set','create','set','create','update']);
  expect(writes[1].data).toMatchObject({revision:4,projectId:'P001',items:[{kind:'remove',id:'one'}]});
  expect(writes[3].data).toMatchObject({revision:4,projectId:'P002',items:[{kind:'upsert',id:'one'}]});
  expect(JSON.stringify(writes)).not.toContain('Synthetic');
});
it('aborts the canonical write on invalid revision and performs no journal reads for a no-op',async()=>{
  const {db,ref,tx,writes}=mockDb('bad');
  await stageRosterJournal(db,tx,first,first);
  await expect(commitNativeRosterChange(db,ref,()=>({after:moved,changed:true,write:t=>t.update(ref,{projectLocationId:'P002'})}))).rejects.toThrow('Invalid roster revision');
  expect(writes).toEqual([]);
  expect(rosterJournalWritesEnabled()).toBe(false);
});

it('does not journal for an out-of-pilot destination or for an empty pilot allowlist',async()=>{
  const one=mockDb();
  vi.stubEnv('LMS_SITETALENT_ROSTER_SYNC_PROJECTS','P001');
  await commitNativeRosterChange(one.db,one.ref,()=>({after:moved,changed:true,write:t=>t.update(one.ref,{projectLocationId:'P002'})}));
  expect(one.writes.map(x=>x.path)).toEqual([
    'lmsPrivateSiteTalentRosterRevisions/P001',
    'lmsPrivateSiteTalentRosterRevisions/P001/changes/0000000000000004','dailyContractors/one',
  ]);
  const none=mockDb();
  vi.stubEnv('LMS_SITETALENT_ROSTER_SYNC_PROJECTS','');
  await commitNativeRosterChange(none.db,none.ref,()=>({after:moved,changed:true,write:t=>t.update(none.ref,{projectLocationId:'P002'})}));
  expect(none.writes.map(x=>x.path)).toEqual(['dailyContractors/one']);
});
