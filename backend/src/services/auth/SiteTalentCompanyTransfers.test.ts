import { afterAll,beforeAll,expect,test,vi } from 'vitest';

const binding=vi.hoisted(()=>({db:null as unknown,scope:vi.fn()}));
vi.mock('../../config/firebase',()=>({db:binding.db}));
vi.mock('./SiteTalentIdentity',()=>({readSiteTalentScope:binding.scope}));
vi.mock('../projectService',()=>({siteTalentProjectsEnabled:()=>true,
  validSiteTalentProjectId:(x:unknown)=>typeof x==='string'&&/^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/.test(x)}));
let service:typeof import('./SiteTalentCompanyTransfers');
const opted=process.env.FIRESTORE_EMULATOR_HOST==='127.0.0.1:18783'&&process.env.TRANSFER_QA==='yes';
let db:FirebaseFirestore.Firestore;
beforeAll(async()=>{
  if(!opted)return;
  const {getFirestore}=await import('firebase-admin/firestore');
  const {initializeApp}=await import('firebase-admin/app');
  db=getFirestore(initializeApp({projectId:'demo-company-transfer-1221'}));
  binding.db=db;
  Object.assign(process.env,{LMS_SITETALENT_COMPANY_TRANSFERS_ENABLED:'true',LMS_SITETALENT_COMPANY_TRANSFER_PROJECTS:'P003',LMS_SITETALENT_MASTER_CATALOG_ENABLED:'true',LMS_SITETALENT_ROSTER_JOURNAL_WRITES:'true',LMS_SITETALENT_ROSTER_SYNC_PROJECTS:'P003,P018'});
  service=await import('./SiteTalentCompanyTransfers');
  const batch=db.batch();
  for(const [id,n] of [['P003','Source'],['P018','Destination']]){
    batch.set(db.collection('Project').doc(id),{department:'PD01',projectName:n,status:'กำลังดำเนินการอยู่'});
  }
  for(const [uid,role,ids] of [['a','AM',['P003']],['b','AM',['P018']],['f','FM',['P003']]] as const){
    batch.set(db.collection('users').doc(uid),{roleId:role,projectLocationIds:[...ids],isActive:true});
  }
  batch.set(db.collection('dailyContractors').doc('fixture-auth'),{employeeId:'SYN-LMS',name:'Synthetic Authorized',projectLocationId:'P003',isActive:true});
  await batch.commit();
  binding.scope.mockImplementation(async(uid:string)=>{
    const p=(await db.collection('users').doc(uid).get()).data();
    if(!p?.isActive)throw Error('No test authorization');
    return {uid,...p};
  });
});
afterAll(async()=>{if(db)await db.terminate();});
test.skipIf(!opted)('actual transfer API service on Firestore emulator enforces scope, replays receipt and rejects unrelated readers',async()=>{
  const handle=service.companyTransfers;
  const a=await handle('a',{action:'scope'});
  expect(a).toMatchObject({managed:[{id:'P003'}]});
  await expect(handle('f',{action:'roster',projectId:'P003'})).rejects.toThrow(/ไม่มีสิทธิ์/);
  await expect(handle('b',{action:'roster',projectId:'P003'})).rejects.toThrow(/ไม่มีสิทธิ์/);
  await expect(handle('a',{action:'request',orderId:'bad',source:'P018',destination:'P003',reason:'Synthetic',workerIds:['fixture-auth']})).rejects.toThrow(/ไม่มีสิทธิ์/);
  const request={action:'request',orderId:'fixture-http-order',source:'P003',destination:'P018',reason:'Synthetic',workerIds:['fixture-auth']};
  await expect(handle('a',request)).resolves.toEqual({status:'PENDING'});
  await expect(handle('a',request)).resolves.toEqual({status:'PENDING'});
  const incoming=await handle('b',{action:'queue',projectId:'P018'});
  expect(incoming).toMatchObject({incoming:[{id:'fixture-http-order',codes:['SYN-LMS']}]});
  const decision={action:'decide',orderId:'fixture-http-order',projectId:'P018',decision:'ACCEPT'};
  await expect(handle('a',decision)).rejects.toThrow(/ไม่มีสิทธิ์/);
  await expect(handle('b',decision)).resolves.toEqual({status:'ACCEPTED'});
  await expect(handle('b',decision)).resolves.toEqual({status:'ACCEPTED'});
  await expect(handle('a',{action:'roster',projectId:'P003'})).resolves.toMatchObject({workers:expect.not.arrayContaining([{id:'fixture-auth'}])});
  expect((await db.collection('dailyContractors').doc('fixture-auth').get()).get('projectLocationId')).toBe('P018');
});
