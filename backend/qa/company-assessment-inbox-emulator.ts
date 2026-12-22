import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { assessmentInstance, COMPANY_ASSESSMENT_GUARDS } from '../src/services/siteTalent/companyAssessment';
import { COMPANY_ASSESSMENT_INBOX, submitGuestCompanyAssessment, triageGuestCompanyAssessment } from '../src/services/siteTalent/companyAssessmentInbox';
import { companyTransferFirestore } from '../src/services/siteTalent/companyTransferFirestore';
import { COMPANY_RECORDS, requestTransfer, decideTransfer, TRANSFER_LOCKS } from '../src/services/siteTalent/companyTransfer';

const host='127.0.0.1:18824';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,host);
const project='demo-company-assessment-inbox';
const db=getFirestore(initializeApp({projectId:project}));
const A='P003',B='P018',C='P019';
const roster=db.collection(COMPANY_RECORDS), inbox=db.collection(COMPANY_ASSESSMENT_INBOX);
const actor={id:'am-a',allowedLmsSites:[A]}, destination={id:'am-b',allowedLmsSites:[B]};
const run=companyTransferFirestore(db,(uid,site,raw)=>{
  const user=raw as {roleId?:string;isActive?:boolean;projectLocationIds?:string[]};
  return user?.roleId==='AM'&&user.isActive===true&&user.projectLocationIds?.includes(site)===true&&uid.startsWith('am-');
});
const ingest=(workerCode:string, extra:object={})=>submitGuestCompanyAssessment(db,{action:'submit',projectId:A,
  workerCode,proposerEmployeeCode:'SELF-REPORTED-QA',skills:{s01:0,s17:2},note:'Synthetic claim',...extra});
const status=(n:number)=>(e:unknown)=>(e as {statusCode?:number}).statusCode===n;
const review=(uid:string,projectId:string,input:object,now?:Date)=>triageGuestCompanyAssessment(db,uid,{projectId,...input},now);
const list=async(uid='am-a',projectId=A,now?:Date)=>{
  const result=await review(uid,projectId,{action:'queue'},now);
  assert('claims' in result);
  return result;
};
const candidate=async(claimId:string,uid='am-a',projectId=A)=>{
  const result=await review(uid,projectId,{action:'candidate',claimId});
  assert('worker' in result);
  return result.worker;
};
const rosterRow=(code:string,projectId=A)=>({employeeId:code,projectLocationId:projectId,
  name:'Synthetic '+code,skillId:'Synthetic role',isActive:true,department:'QA'});
const hasAssessment=async(id:string)=>{
  const person=await roster.doc(id).get();
  const ref=assessmentInstance(db,person);
  assert(ref);
  return (await ref.get()).exists;
};
const claimFor=async(code:string,uid='am-a',projectId=A)=>{
  const c=(await list(uid,projectId)).claims.find(x=>x.workerCode===code);
  assert(c,'Expected an authorized inbox row');
  return c;
};

async function main(){
  const clean=await fetch('http://'+host+'/emulator/v1/projects/'+project+'/databases/(default)/documents',{method:'DELETE'});
  assert(clean.ok);
  const seed=db.batch();
  for(const site of [A,B,C])seed.set(db.collection('Project').doc(site),{
    status:'กำลังดำเนินการอยู่',isActive:site!==C,projectName:site,department:'QA',
  });
  for(const [id,site,roleId] of [['am-a',A,'AM'],['am-b',B,'AM'],['fm-a',A,'FM']] as const)
    seed.set(db.collection('users').doc(id),{roleId,isActive:true,projectLocationIds:[site]});
  for(const [id,code,site] of [['zero','SYN-0',A],['edit','SYN-EDIT',A],['recycle','SYN-R',A],
    ['move','SYN-MOVE',A],['amb-a','SYN-AMB',A],['amb-b','SYN-AMB',B],
    ['history-new','SYN-H',A],['history-old','SYN-H-OLD',B],
    ['mixed','Qa-A',A],['upper','QA-A',A],['narrow','AX',A],['wide','ＡＸ',A]] as const)
    seed.set(roster.doc(id),{...rosterRow(code,site),...(id==='history-old'?{idHistory:['SYN-H']}: {})});
  await seed.commit();

  const zeroBefore=await roster.doc('zero').get();
  const receipt=await ingest('SYN-0');
  assert.deepEqual(receipt,{received:true});
  assert.deepEqual(await ingest('SYN-0',{skills:{s17:2,s01:0}}),receipt);
  assert.deepEqual(await ingest('SYN-NO-MATCH'),receipt);
  assert.deepEqual(await ingest('SYN-0',{projectId:C}),receipt);
  assert.deepEqual(await ingest('SYN-0',{projectId:'UNKNOWN'}),receipt);
  await assert.rejects(ingest('SYN-0',{workerId:'zero'}),status(400));
  await assert.rejects(ingest('SYN-0',{skills:{s18:1}}),status(400));
  assert.equal((await list()).claims.length,2);
  for(let i=0;i<4;i++)assert.deepEqual(await ingest('SYN-MANY-CLAIMS',{note:'Synthetic variant '+i}),receipt);
  assert.equal((await list()).claims.filter(c=>c.workerCode==='SYN-MANY-CLAIMS').length,3);
  assert.equal((await inbox.doc(C).collection('days').get()).size,0);
  assert.equal((await inbox.doc('UNKNOWN').collection('days').get()).size,0);
  assert.equal(await hasAssessment('zero'),false);
  assert.equal((await db.collection(COMPANY_ASSESSMENT_GUARDS).doc('zero').get()).exists,false);
  assert.equal((await db.collection(TRANSFER_LOCKS).doc('zero').get()).exists,false);
  assert.equal((await roster.doc('zero').get()).updateTime?.isEqual(zeroBefore.updateTime!),true);
  await assert.rejects(list('fm-a'),status(403));
  await assert.rejects(list('am-b',A),status(403));
  assert.equal((await list('am-b',B)).claims.length,0);
  // Exact canonical spellings are different identities; never case-fold or NFKC them.
  for(const [code,expected] of [['Qa-A','mixed'],['QA-A','upper'],['AX','narrow'],['ＡＸ','wide']]){
    assert.deepEqual(await ingest(' '+code+' '),receipt);
    assert.equal((await candidate((await claimFor(code)).claimId))?.workerId,expected);
  }

  const claim=await claimFor('SYN-0');
  const matched=await candidate(claim.claimId);
  assert(matched);
  assert.equal(matched.workerId,'zero');
  assert.deepEqual(matched.skills,{});
  assert.equal(await candidate((await claimFor('SYN-NO-MATCH')).claimId),null);
  await assert.rejects(review('am-a',A,{action:'decide',claimId:claim.claimId,decision:'APPROVE',
    workerId:'zero',workerVersion:matched.workerVersion,revision:matched.revision}),status(400));
  const approve={action:'decide',claimId:claim.claimId,decision:'APPROVE',workerId:'zero',
    workerVersion:matched.workerVersion,revision:matched.revision,confirmIdentity:true,skills:{s01:0}};
  await assert.rejects(review('am-a',A,{...approve,workerId:'amb-a'}),status(409));
  await assert.rejects(review('am-a',A,{...approve,skills:{s15:1}}),status(400));
  const outcomes=await Promise.all([review('am-a',A,approve),review('am-a',A,approve)]);
  assert.deepEqual(outcomes,[{decision:'APPROVE'},{decision:'APPROVE'}]);
  const scored=assessmentInstance(db,await roster.doc('zero').get());
  assert(scored);
  assert.deepEqual((await scored.get()).get('skills'),{s01:0});
  assert.equal((await scored.get()).get('revision'),1);
  assert.equal((await scored.collection('reviewAudit').get()).size,1);
  const audited=(await scored.collection('reviewAudit').get()).docs[0];
  assert.equal(audited.get('source'),'GUEST_INBOX');
  assert.equal(audited.get('unverified'),true);
  assert.equal(audited.get('proposerEmployeeCode'),'SELF-REPORTED-QA');

  for(const code of ['SYN-EDIT','SYN-R','SYN-MOVE','SYN-AMB','SYN-H'])await ingest(code);
  const movedClaim=await claimFor('SYN-MOVE');
  assert(await candidate(movedClaim.claimId));
  // Guest intake is not a transfer hold. An in-flight or completed transfer does not bind the old guest claim.
  await requestTransfer(run,actor,{orderId:'synthetic-guest-move',source:A,destination:B,
    members:[{docId:'move',employeeId:'SYN-MOVE'}],reason:'Synthetic move with unbound claim'});
  assert.equal(await candidate(movedClaim.claimId),null);
  await decideTransfer(run,destination,'synthetic-guest-move','ACCEPT');
  assert.equal((await roster.doc('move').get()).get('projectLocationId'),B);
  assert.equal(await candidate(movedClaim.claimId),null);
  assert.equal((await list('am-b',B)).claims.length,0);
  await roster.doc('edit').update({name:'Ordinary canonical edit after claim'});
  const recycle=roster.doc('recycle');
  await recycle.delete();
  await recycle.create(rosterRow('SYN-R'));
  for(const code of ['SYN-EDIT','SYN-R','SYN-AMB','SYN-H']){
    const uncertain=await claimFor(code);
    assert.equal(await candidate(uncertain.claimId),null);
    const reject={action:'decide',claimId:uncertain.claimId,decision:'REJECT'};
    assert.deepEqual(await review('am-a',A,reject),{decision:'REJECT'});
    assert.deepEqual(await review('am-a',A,reject),{decision:'REJECT'});
  }
  assert.equal(await hasAssessment('recycle'),false);

  const capWorkers=Array.from({length:52},(_,i)=>'SYN-CAP-'+String(i).padStart(2,'0'));
  for(const code of capWorkers)assert.deepEqual(await ingest(code,{projectId:B,note:''}),receipt);
  assert.equal((await list('am-b',B)).claims.length,50);
  const inDays=(await inbox.doc(B).collection('days').get()).docs;
  assert.equal(inDays.length,1);
  assert.equal(inDays[0].get('total'),50);
  const sevenDaysLater=new Date(Date.now()+7*86_400_000+5000);
  assert.equal((await list('am-b',B,sevenDaysLater)).claims.length,0);
  await submitGuestCompanyAssessment(db,{action:'submit',projectId:B,workerCode:'SYN-AFTER-EXPIRY',
    proposerEmployeeCode:'SYN-QA',skills:{s01:0},note:''},sevenDaysLater);
  const refreshed=await list('am-b',B,sevenDaysLater);
  assert.equal(refreshed.claims.length,1);
  assert.equal(refreshed.claims[0].workerCode,'SYN-AFTER-EXPIRY');
  assert.equal((await inbox.doc(B).collection('days').get()).size,1);

  const now=Math.floor(Date.now()/1000),uid='am-a',claims={
    iss:'https://securetoken.google.com/'+project,aud:project,iat:now,exp:now+1800,
    sub:uid,user_id:uid,firebase:{sign_in_provider:'custom',identities:{}},
  };
  const jwt=[{alg:'none',typ:'JWT'},claims].map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.')+'.';
  const endpoint='http://'+host+'/v1/projects/'+project+'/databases/(default)/documents/';
  const headers={Authorization:'Bearer '+jwt,'Content-Type':'application/json'};
  assert.equal((await fetch(endpoint+COMPANY_RECORDS+'/zero',{headers})).status,200);
  for(const path of [COMPANY_ASSESSMENT_INBOX+'/'+B,COMPANY_ASSESSMENT_INBOX+'/'+B+'/days/'+inDays[0].id]){
    assert.equal((await fetch(endpoint+path,{headers})).status,403);
    assert.equal((await fetch(endpoint+path,{headers,method:'PATCH',
      body:JSON.stringify({fields:{rogue:{stringValue:'synthetic'}}})})).status,403);
  }
  console.log('PASS blind company guest inbox: opaque/dedup/cap/expiry, no anonymous identity lookup or hold, scoped explicit review, zero, stale/recreated/duplicate/historical rejection, direct-client Rules denial.');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.terminate());
