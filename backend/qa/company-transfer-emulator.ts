import assert from "node:assert/strict";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { companyTransferFirestore } from "../src/services/siteTalent/companyTransferFirestore";
import { requestTransfer,decideTransfer,TRANSFER_ORDERS } from "../src/services/siteTalent/companyTransfer";
import { planRosterRead } from "../src/services/auth/SiteTalentRosterReadPlan";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:18783");
process.env.LMS_SITETALENT_ROSTER_JOURNAL_WRITES="true";
process.env.LMS_SITETALENT_ROSTER_SYNC_PROJECTS="P003,P018";
const db=getFirestore(initializeApp({projectId:"demo-company-transfer-1221"}));
const source="P003",destination="P018";
const roster=db.collection("dailyContractors"),heads=db.collection("lmsPrivateSiteTalentRosterRevisions");
const run=companyTransferFirestore(db, (uid,site)=>uid==="source"?site===source:uid==="destination"&&site===destination);
const a={id:"source",allowedLmsSites:[source]}, b={id:"destination",allowedLmsSites:[destination]};
const members=["a","b","c"].map(docId=>({docId,employeeId:"demo-"+docId}));
const details={orderId:"order-1",source,destination,members,reason:"Synthetic move"};
const first=roster.doc("a");
const order=db.collection(TRANSFER_ORDERS).doc(details.orderId);
async function revisions(){return Promise.all([source,destination].map(async p=>(await heads.doc(p).get()).get("revision")));}
async function main(){
  const batch=db.batch();
  for(const [id,department] of [[source,"PD01"],[destination,"PD03"]]){
    batch.set(db.collection("Project").doc(id),{department,status:"กำลังดำเนินการอยู่"});
    batch.set(heads.doc(id),{authoritative:true,generation:"synthetic",revision:11});
  }
  for(const {docId,employeeId} of members)batch.set(roster.doc(docId),{employeeId,name:"Dummy "+docId,projectLocationId:source,department:"PD01",dailyWageRate:511,isActive:true});
  await batch.commit();
  assert.equal((await order.get()).exists,false);
  await requestTransfer(run,a,details);
  await requestTransfer(run,a,details);
  assert.equal((await first.get()).get("projectLocationId"),source);
  assert.deepEqual(await revisions(),[11,11]);
  await assert.rejects(decideTransfer(run,a,details.orderId,"ACCEPT"));
  const shot=await first.get();
  const stamp=(time:typeof shot.createTime)=>time?time.seconds+":"+time.nanoseconds:"";
  const photo=db.collection("lmsPrivateSiteTalentCompanyPhotos").doc(first.id);
  await photo.set({workerKey:stamp(shot.createTime),pendingProjectId:source,pendingWorkerRevision:stamp(shot.updateTime)});
  await assert.rejects(decideTransfer(run,b,details.orderId,"ACCEPT"));
  assert.deepEqual(await revisions(),[11,11]);
  assert.equal((await order.get()).get("status"),"PENDING");
  await photo.delete();
  // Force a change-event collision to prove order, rows and both heads stay put on write failure.
  const collision=heads.doc(destination).collection("changes").doc("0000000000000012");
  await collision.set({});

  await assert.rejects(decideTransfer(run,b,details.orderId,"ACCEPT"));
  assert.deepEqual(await revisions(),[11,11]);
  assert.equal((await first.get()).get("projectLocationId"),source);
  assert.equal((await order.get()).get("status"),"PENDING");
  await collision.delete();
  const outcomes=await Promise.all([decideTransfer(run,b,details.orderId,"ACCEPT"),decideTransfer(run,b,details.orderId,"ACCEPT")]);
  assert.deepEqual(outcomes.map(x=>x.status),["ACCEPTED","ACCEPTED"]);
  assert.deepEqual(await revisions(),[13,13]);
  assert.equal((await first.get()).get("dailyWageRate"),511);
  for(const {docId} of members)assert.equal((await roster.doc(docId).get()).get("projectLocationId"),destination);
  for(const [site,kind] of [[source,"remove"],[destination,"upsert"]]){
    const events=(await heads.doc(site).collection("changes").orderBy("revision").get()).docs.map(d=>d.data());
    assert.deepEqual(events.map(e=>e.items.length),[2,1]);
    const plan=planRosterRead(site,11,13,events);
    assert.equal(plan.kind,"delta");
    if(plan.kind==="delta")assert.deepEqual(plan.changes.map(c=>[c.id,c.kind]),members.map(m=>[m.docId,kind]));
  }
  console.log("PASS actual Firestore transaction: pending holds source; incorrect destination identity blocked; pending photo blocks; ledger write conflict rolls back; 3-worker all-or-nothing; same ID retries without extra revisions; source remove and destination upsert conform to deployed reader.");
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.terminate());
