import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { COMPANY_ASSESSMENTS, COMPANY_ASSESSMENT_QUEUES, COMPANY_ASSESSMENT_GUARDS, runCompanyAssessment, assessmentInstance, guardAssessmentIdentityReplacement } from '../src/services/siteTalent/companyAssessment';
import { companyTransferFirestore } from '../src/services/siteTalent/companyTransferFirestore';
import { commitNativeRosterChange } from '../src/services/auth/SiteTalentRosterJournal';
import { COMPANY_RECORDS, TRANSFER_ORDERS, TRANSFER_LOCKS, requestTransfer, decideTransfer } from '../src/services/siteTalent/companyTransfer';

const host='127.0.0.1:18814';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,host,'Only run against the fixture emulator on loopback.');
const projectId='demo-company-assessment-all';
process.env.LMS_SITETALENT_COMPANY_ASSESSMENT_WRITE_SCOPE='all-active';
const db=getFirestore(initializeApp({projectId}));
const A='P003', B='P018', C='P019', D='P022';
const source={id:'source',allowedLmsSites:[A]},destination={id:'destination',allowedLmsSites:[B]};
const roster=db.collection(COMPANY_RECORDS), orders=db.collection(TRANSFER_ORDERS), locks=db.collection(TRANSFER_LOCKS);
const runner=companyTransferFirestore(db,(uid,project,raw)=>{
  const p=raw as {projectLocationIds?:string[]; isActive?:boolean; roleId?:string};
  return (uid==='source'||uid==='destination') && p?.isActive===true&&p.roleId==='AM'&&p.projectLocationIds?.includes(project)===true;
});
const workers=['a','b','race','recreate'];
const fixture=(id:string)=>({employeeId:'SYN-'+id,name:'Synthetic '+id,projectLocationId:A,department:'Q01',skillId:'fixture',isActive:true,dailyWageRate:100});
const member=(id:string)=>({docId:id,employeeId:'SYN-'+id});
const move=(id:string,...ids:string[])=>({orderId:id,source:A,destination:B,reason:'Synthetic QA',members:ids.map(member)});
const badStatus=(status:number)=>(err:unknown)=>(err as {statusCode?:number}).statusCode===status;
const detail=async(uid:string,workerId:string,project=A)=>{
  const v=await runCompanyAssessment(db,uid,{action:'details',projectId:project,workerId});
  assert('workerVersion' in v);
  return v;
};
const proposal=async(uid:string,workerId:string,fields:object={})=>{
  const {revision,workerVersion}=await detail(uid,workerId);
  const v=await runCompanyAssessment(db,uid,{action:'propose',projectId:A,workerId,revision,workerVersion,skills:{s01:0},note:'Synthetic note',...fields});
  assert('pending' in v);
  return v;
};
const assess=(uid:string,workerId:string,fields:object)=>runCompanyAssessment(db,uid,{projectId:A,workerId,...fields});
const review=async(workerId:string,proposalId:string,decision:'APPROVE'|'REJECT',other:object={})=>{
  const v=await assess('source',workerId,{action:'decide',proposalId,decision,...other});
  assert('skills' in v);
  return v;
};
const queue=async(uid:string,project=A)=>{
  const v=await runCompanyAssessment(db,uid,{action:'queue',projectId:project});
  assert('workers' in v);
  return v.workers.map(x=>x.workerId);
};
const stamp=(s:{seconds:number;nanoseconds:number})=>s.seconds+':'+s.nanoseconds;

async function main(){
  const clear=await fetch('http://'+host+'/emulator/v1/projects/'+projectId+'/databases/(default)/documents',{method:'DELETE'});
  assert(clear.ok);
  const seed=db.batch();
  for(const [uid,project,roleId] of [['source',A,'AM'],['destination',B,'AM'],['fm',A,'FM'],['fm-dest',B,'FM'],['outsider',D,'AM'],['north',C,'AM'],['client-admin',A,'Admin']]){
    seed.set(db.collection('users').doc(uid),{roleId,isActive:true,projectLocationIds:[project]});
  }
  for(const [id,department] of [[A,'Q01'],[B,'Q02'],[C,'Q03'],[D,'Q04']]){
    seed.set(db.collection('Project').doc(id),{status:'กำลังดำเนินการอยู่',projectName:id,department,isActive:true});
  }
  workers.forEach(id=>seed.set(roster.doc(id),fixture(id)));
  seed.set(roster.doc('outside'),{...fixture('outside'),projectLocationId:C});
  seed.set(roster.doc('not-pending'),{...fixture('not-pending'),projectLocationId:D});
  await seed.commit();
  const initial=await detail('source','a');
  assert.deepEqual(initial.skills,{});
  assert.equal(initial.pending,null);
  assert.equal(initial.revision,0);
  await assert.rejects(detail('outsider','a'),badStatus(403));
  await assert.rejects(detail('destination','a',B),badStatus(403));
  const fm=await detail('fm','a');
  assert(fm.canPropose && !fm.canDecide);
  const searching=await runCompanyAssessment(db,'fm',{action:'search',projectId:A,query:'SYN-A'});
  assert('workers' in searching && searching.workers[0]?.workerId==='a');
  await assert.rejects(queue('fm'),badStatus(403));
  await assert.rejects(proposal('fm','a'),badStatus(400));
  await assert.rejects(proposal('source','a',{skills:{s18:0}}),badStatus(400));
  await assert.rejects(proposal('source','a',{skills:{s01:null}}),badStatus(400));

  const first=await proposal('source','a');
  assert(first.pending && first.pending.skills.s01===0 && !Object.prototype.hasOwnProperty.call(first.skills,'s01'));
  assert.deepEqual(await queue('source'),['a']);
  assert.equal((await db.collection(COMPANY_ASSESSMENT_GUARDS).doc('a').get()).get('proposalId'),first.pending?.proposalId);
  const again=await proposal('source','a',{revision:initial.revision,workerVersion:initial.workerVersion});
  assert.equal(again.pending?.proposalId,first.pending.proposalId);
  assert.equal(again.revision,first.revision);
  assert.equal((await detail('fm','a')).pending,null);
  await assert.rejects(assess('fm','a',{action:'decide',proposalId:first.pending.proposalId,decision:'APPROVE'}),badStatus(403));
  await assert.rejects(requestTransfer(runner,source,move('blocked-group','b','a')));
  assert.equal((await orders.doc('blocked-group').get()).exists,false);
  assert.equal((await locks.doc('b').get()).exists,false);
  assert.equal((await roster.doc('b').get()).get('projectLocationId'),A);
  const aRef=roster.doc('a');
  for(const patch of [{projectLocationId:B},{isActive:false},{isDeleted:true}]){
    await assert.rejects(commitNativeRosterChange(db,aRef,before=>({
      after:{...before,...patch,id:'a'},changed:true,write:tx=>tx.update(aRef,patch),
    }),false),badStatus(409));
  }
  assert.equal((await aRef.get()).get('projectLocationId'),A);


  await assert.rejects(review('a',first.pending.proposalId,'APPROVE',{skills:{s02:2}}),badStatus(400));
  const applied=await review('a',first.pending.proposalId,'APPROVE',{skills:{s01:0},note:'Synthetic feedback'});
  assert.equal(applied.skills.s01,0);
  assert.equal(applied.pending,null);
  const retry=await review('a',first.pending.proposalId,'APPROVE',{skills:{s01:0},note:'Synthetic feedback'});
  assert.equal(retry.revision,applied.revision);
  assert.equal(retry.history.length,1);
  assert.deepEqual(await queue('source'),[]);
  assert.equal((await db.collection(COMPANY_ASSESSMENT_GUARDS).doc('a').get()).exists,false);
  const firstRecord=assessmentInstance(db,await roster.doc('a').get());
  assert(firstRecord);
  assert.equal((await firstRecord.collection('reviewAudit').get()).size,1);
  const stableBefore=await detail('source','a');
  // Editable code changes must not reset approved scores.
  await roster.doc('a').update({employeeId:'SYN-a-renamed'});
  const stableAfter=await detail('source','a');
  assert.equal(stableAfter.skills.s01,0);
  assert.notEqual(stableBefore.workerVersion,stableAfter.workerVersion);
  assert.equal(stableBefore.revision,stableAfter.revision);
  await assert.rejects(proposal('source','a',{workerVersion:stableBefore.workerVersion}),badStatus(409));

  const group=move('whole-group','a','b');
  group.members[0].employeeId='SYN-a-renamed';
  await requestTransfer(runner,source,group);
  await assert.rejects(proposal('source','a'),badStatus(409));
  // Exercise the accept-time check too, using a synthetic out-of-band pending injection.
  const bDoc=await roster.doc('b').get(), bProfile=assessmentInstance(db,bDoc);
  assert(bProfile);
  await bProfile.set({skills:{},revision:0,pending:{proposalId:'unexpected'},history:[]});
  await assert.rejects(decideTransfer(runner,destination,group.orderId,'ACCEPT'));
  assert.equal((await roster.doc('a').get()).get('projectLocationId'),A);
  assert.equal((await roster.doc('b').get()).get('projectLocationId'),A);
  await bProfile.delete();
  const accepted=await decideTransfer(runner,destination,group.orderId,'ACCEPT');
  assert.equal(accepted.status,'ACCEPTED');
  const received=await detail('destination','a',B);
  assert.equal(received.skills.s01,0);
  assert.equal(received.canPropose,true);
  await assert.rejects(runCompanyAssessment(db,'source',{action:'search',projectId:B,query:'SYN-a'}),badStatus(403));
  const assignedSearch=await runCompanyAssessment(db,'fm-dest',{action:'search',projectId:B,query:'renamed'});
  assert('workers' in assignedSearch && assignedSearch.workers[0]?.workerId==='a');
  const receivedProposal=await runCompanyAssessment(db,'fm-dest',{action:'propose',projectId:B,workerId:'a',
    skills:{s02:1},revision:received.revision,workerVersion:received.workerVersion,proposerEmployeeCode:'EMP-B'});
  assert('pending' in receivedProposal && receivedProposal.pending===null);
  const destQueue=(await detail('destination','a',B)).pending;
  assert(destQueue);
  const destReviewed=await runCompanyAssessment(db,'destination',{action:'decide',projectId:B,workerId:'a',
    proposalId:destQueue.proposalId,decision:'APPROVE'});
  assert('skills' in destReviewed && destReviewed.skills.s01===0 && destReviewed.skills.s02===1);
  assert.equal(received.history[0].skills.s01,0);
  assert.equal(received.history[0].note,'');
  assert.equal(received.history[0].reviewNote,'');
  assert.equal(received.history[0].projectId,'');
  await assert.rejects(detail('source','a'),badStatus(403));
  await assert.rejects(assess('source','a',{action:'propose',skills:{s01:2},revision:stableAfter.revision,workerVersion:stableAfter.workerVersion}),badStatus(403));

  const raceDetail=await detail('source','race');
  const races=await Promise.allSettled([
    assess('source','race',{action:'propose',skills:{s04:1},revision:raceDetail.revision,workerVersion:raceDetail.workerVersion}),
    requestTransfer(runner,source,move('race-group','race')),
  ]);
  assert.equal(races.filter(x=>x.status==='fulfilled').length,1);
  const currentRace=await detail('source','race');
  assert.notEqual(!!currentRace.pending,(await locks.doc('race').get()).exists);

  // P019/P022 remain outside the transfer pilot. Their existing native move path
  // is allowed only after review, and an ordinary edit never erases the score.
  const ordinary=roster.doc('outside');
  const info=await detail('north','outside',C);
  await assert.rejects(runCompanyAssessment(db,'outsider',{action:'search',projectId:C,query:'outside'}),badStatus(403));
  const pendingC=await runCompanyAssessment(db,'north',{action:'propose',projectId:C,workerId:'outside',
    skills:{s17:0},revision:info.revision,workerVersion:info.workerVersion});
  assert('pending' in pendingC && pendingC.pending);
  const index=await db.collection(COMPANY_ASSESSMENT_GUARDS).doc('outside').get();
  assert.equal(index.get('projectId'),C);
  const native=async(patch:Record<string,unknown>)=>commitNativeRosterChange(db,ordinary,before=>({
    after:{...before,...patch,id:'outside'},changed:true,write:tx=>tx.update(ordinary,patch),
  }),false);
  assert.equal(await native({name:'Synthetic editable name'}),true);
  await assert.rejects(native({projectLocationId:D}),badStatus(409));
  await assert.rejects(native({isActive:false}),badStatus(409));
  await assert.rejects(native({isDeleted:true}),badStatus(409));
  await assert.rejects(db.runTransaction(async tx => guardAssessmentIdentityReplacement(db,tx,await tx.get(ordinary))),badStatus(409));
  process.env.LMS_SITETALENT_COMPANY_ASSESSMENT_WRITE_SCOPE='';
  await assert.rejects(runCompanyAssessment(db,'north',{action:'search',projectId:C,query:'outside'}),badStatus(403));
  if(!('pending' in pendingC)||!pendingC.pending)throw Error('missing C pending');
  await runCompanyAssessment(db,'north',{action:'decide',projectId:C,workerId:'outside',proposalId:pendingC.pending.proposalId,decision:'APPROVE'});
  process.env.LMS_SITETALENT_COMPANY_ASSESSMENT_WRITE_SCOPE='all-active';
  await assert.rejects(db.runTransaction(async tx=>guardAssessmentIdentityReplacement(db,tx,await tx.get(ordinary))),badStatus(409));
  assert.equal(await native({projectLocationId:D}),true);
  await assert.rejects(detail('north','outside',C),badStatus(403));
  const movedD=await detail('outsider','outside',D);
  assert.equal(movedD.skills.s17,0);
  assert(movedD.canPropose);
  await db.collection('Project').doc(D).update({isActive:false});
  await assert.rejects(detail('outsider','outside',D),badStatus(403));
  await assert.rejects(runCompanyAssessment(db,'outsider',{action:'propose',projectId:D,workerId:'outside',
    skills:{s11:2},revision:movedD.revision,workerVersion:movedD.workerVersion}),badStatus(403));
  await db.collection('Project').doc(D).update({isActive:true});


  const original=await proposal('fm','recreate',{proposerEmployeeCode:'EMP-FM'});
  assert.equal(original.pending,null);
  const targeted=await detail('source','recreate');
  assert(targeted.pending);
  const rejected=await review('recreate',targeted.pending.proposalId,'REJECT');
  assert.equal(rejected.history[0].decision,'REJECT');
  assert.deepEqual(rejected.skills,{});
  const old=await detail('source','recreate');
  const beforeRecreate=assessmentInstance(db,await roster.doc('recreate').get());
  await roster.doc('recreate').delete();
  await roster.doc('recreate').create(fixture('recreate'));
  const newState=await detail('source','recreate');
  assert.notEqual(newState.workerVersion,old.workerVersion);
  assert.equal(newState.revision,0);
  assert.deepEqual(newState.history,[]);
  await assert.rejects(proposal('source','recreate',{workerVersion:old.workerVersion}),badStatus(409));
  assert(beforeRecreate && (await beforeRecreate.get()).exists);

  // The local Firestore rules test must have a positive signed-in control.
  const now=Math.floor(Date.now()/1000),uid='client-admin',claim={
    iss:'https://securetoken.google.com/'+projectId,aud:projectId,iat:now,exp:now+1800,
    sub:uid,user_id:uid,firebase:{sign_in_provider:'custom',identities:{}},
  };
  const jwt=[{alg:'none',typ:'JWT'},claim].map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.')+'.';
  const endpoint='http://'+host+'/v1/projects/'+projectId+'/databases/(default)/documents/';
  const authenticated={Authorization:'Bearer '+jwt,'Content-Type':'application/json'};
  const control=await fetch(endpoint+COMPANY_RECORDS+'/a',{headers:authenticated});
  assert.equal(control.status,200,'signed-in emulator control can read native roster');
  const bVersion=stamp((await roster.doc('a').get()).createTime!);
  for(const path of [
    COMPANY_ASSESSMENTS+'/a',
    COMPANY_ASSESSMENTS+'/a/instances/'+bVersion,
    COMPANY_ASSESSMENTS+'/a/instances/'+bVersion+'/reviewAudit/'+first.pending.proposalId,
    COMPANY_ASSESSMENT_QUEUES+'/'+A+'/pending/a',
    COMPANY_ASSESSMENT_GUARDS+'/a',
  ]){
    assert.equal((await fetch(endpoint+path,{headers:authenticated})).status,403);
    assert.equal((await fetch(endpoint+path,{method:'PATCH',headers:authenticated,
      body:JSON.stringify({fields:{test:{stringValue:'synthetic'}}})})).status,403);
  }
  if(process.env.QA_ASSESSMENT_RULES_CANDIDATE==='1'){
    for(const [uid,site,person] of [['source',A,'recreate'],['destination',B,'b'],['outsider',D,'outside']]){
      const state=await detail(uid,person,site);
      await runCompanyAssessment(db,uid,{action:'propose',projectId:site,workerId:person,
        skills:{s03:2},revision:state.revision,workerVersion:state.workerVersion});
      const mutate=(field:string,value:object)=>fetch(endpoint+COMPANY_RECORDS+'/'+person+'?updateMask.fieldPaths='+field,{
        method:'PATCH',headers:authenticated,body:JSON.stringify({fields:{[field]:value}}),
      });
      assert.equal((await mutate('name',{stringValue:'Synthetic profile edit'})).status,200);
      assert.equal((await mutate('projectLocationId',{stringValue:C})).status,403);
      assert.equal((await mutate('isActive',{booleanValue:false})).status,403);
      assert.equal((await mutate('isDeleted',{booleanValue:true})).status,403);
      assert.equal((await fetch(endpoint+COMPANY_RECORDS+'/'+person,{method:'DELETE',headers:authenticated})).status,403);
      const guarded=await detail(uid,person,site);
      assert(guarded.pending);
      await runCompanyAssessment(db,uid,{action:'decide',projectId:site,workerId:person,proposalId:guarded.pending.proposalId,decision:'REJECT'});
      assert.equal((await mutate('isActive',{booleanValue:false})).status,200);
    }
    console.log('PASS all-project candidate Rules: ordinary direct edits permitted; pending move/deactivate/archive/delete blocked at P003, P018 and P022; each restores after source review.');
  }
  console.log('PASS: scoped AM/FM search and proposals, queue and review, no0 vs 0, idempotency, code edits, cross-site and stale-tab checks, atomic group/race, recreated identity, and direct Firestore default denial.');
}

main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.terminate());
