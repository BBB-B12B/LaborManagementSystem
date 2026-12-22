import { test } from "node:test";
import assert from "node:assert/strict";
import { COMPANY_RECORDS, TRANSFER_ORDERS, requestTransfer, decideTransfer, TransferConflict,
  type SharedRun } from "./companyTransfer";
function setup() {
  const db = new Map<string, object>();
  const row = (collection: string, id: string) => `${collection}/${id}`;
  const members = ["0007","0008"].map(employeeId=>({ docId:`DC-${employeeId}`,employeeId }));
  const [one,two] = members.map(w=>row(COMPANY_RECORDS,w.docId));
  for (const [i,k] of [one,two].entries()) db.set(k,{employeeId:members[i].employeeId,projectLocationId:"A",
    department:"OLD",isActive:true,dailyWageRate:501+i,passwordHash:"not-a-real-secret"});
  db.set("Project/A",{isActive:true,status:"กำลังดำเนินการอยู่",department:"OLD"});
  db.set("Project/B",{isActive:true,status:"กำลังดำเนินการอยู่",department:"NEW"});
  let queue: Promise<unknown> = Promise.resolve();
  const run: SharedRun = fn => {
    const result = queue.then(async()=>{
      const copy = structuredClone(db);
      const result = await fn({
        get:async <T>(collection:string,id:string) => copy.get(row(collection,id)) as T | undefined,
        put:(c,i,value)=>{ copy.set(row(c,i),value); },
        patch:(c,i,value)=>{ copy.set(row(c,i),{...copy.get(row(c,i)),...value}); },
        remove:(c,i)=>{ copy.delete(row(c,i)); },
        assertStillAuthorized:async()=>{},
        assertNoPendingCompanyReview:async(id)=>{if(copy.has(row("pending",id)))throw new TransferConflict("CONFLICT");},
        stageRosterChanges:async changes=>{copy.set("test/changes",{changes});},
      });
      db.clear(); copy.forEach((v,k)=>db.set(k,v)); return result;
    });
    queue = result.catch(()=>{}); return result;
  };
  const person = (k:string) => db.get(k) as {projectLocationId:string; department:string; dailyWageRate:number};
  return {db,run,one,two,person,req:{orderId:"test-1",source:"A",destination:"B",reason:"synthetic test",members}};
}
const a = {id:"ADMIN-A",allowedLmsSites:["A"]}, b = {id:"ADMIN-B",allowedLmsSites:["B"]};
const reason = (code:string) => (e:unknown) => e instanceof TransferConflict && e.code===code;

test("same LMS record: pending stays at source, destination acceptance updates the group once", async()=>{
  const {db,run,one,two,person,req}=setup();
  assert.deepEqual(await requestTransfer(run,a,req),{status:"PENDING"});
  assert.equal(person(one).projectLocationId,"A");
  await assert.rejects(decideTransfer(run,a,req.orderId,"ACCEPT"),reason("FORBIDDEN"));
  const receipts=await Promise.allSettled([decideTransfer(run,b,req.orderId,"ACCEPT"),decideTransfer(run,b,req.orderId,"ACCEPT")]);
  assert.equal(receipts.filter(r=>r.status==="fulfilled").length,2);
  for(const k of [one,two]) { assert.equal(person(k).projectLocationId,"B"); assert.equal(person(k).department,"NEW"); }
  assert.equal(person(one).dailyWageRate,501);
  assert.equal(Object.keys(db.get(one)!).includes("passwordHash"),true);
  assert.match(JSON.stringify(db.get(`${TRANSFER_ORDERS}/${req.orderId}`)),/ACCEPTED/);
  assert.doesNotMatch(JSON.stringify(db.get(`${TRANSFER_ORDERS}/${req.orderId}`)),/password|wage/i);
});
test("reject releases the lock and does not change the master roster", async()=>{
  const {run,one,person,req}=setup();
  await requestTransfer(run,a,req);
  await assert.rejects(requestTransfer(run,a,{...req,orderId:"other"}),reason("CONFLICT"));
  await decideTransfer(run,b,req.orderId,"REJECT");
  assert.equal(person(one).projectLocationId,"A");
  assert.deepEqual(await requestTransfer(run,a,{...req,orderId:"retry"}),{status:"PENDING"});
});
test("external site change or disabled destination blocks accept without partial movement",async()=>{
  const {db,run,one,two,person,req}=setup();
  await requestTransfer(run,a,req);
  db.set(two,{...db.get(two),projectLocationId:"C"});
  await assert.rejects(decideTransfer(run,b,req.orderId,"ACCEPT"),reason("CONFLICT"));
  assert.equal(person(one).projectLocationId,"A");
  assert.equal(person(two).projectLocationId,"C");
  db.set("Project/B",{isActive:false,status:"กำลังดำเนินการอยู่",department:"NEW"});
  await assert.rejects(decideTransfer(run,b,req.orderId,"ACCEPT"),reason("CONFLICT"));
  assert.equal(person(one).projectLocationId,"A");
});

test("launch has no write, repeated request and receipt keep the first outcome, pending photo prevents a move",async()=>{
  const {db,run,one,person,req}=setup();
  assert.equal(db.has(`${TRANSFER_ORDERS}/${req.orderId}`),false);
  await requestTransfer(run,a,req);
  assert.deepEqual(await requestTransfer(run,a,req),{status:"PENDING"});
  db.set("pending/"+req.members[0].docId,{});
  await assert.rejects(decideTransfer(run,b,req.orderId,"ACCEPT"),reason("CONFLICT"));
  assert.equal(person(one).projectLocationId,"A");
  assert.equal(db.has("test/changes"),false);
  db.delete("pending/"+req.members[0].docId);
  assert.deepEqual(await decideTransfer(run,b,req.orderId,"ACCEPT"),{status:"ACCEPTED"});
  const written=db.get("test/changes");
  assert.deepEqual(await decideTransfer(run,b,req.orderId,"ACCEPT"),{status:"ACCEPTED"});
  assert.deepEqual(db.get("test/changes"),written);
  await assert.rejects(decideTransfer(run,b,req.orderId,"REJECT"),reason("CONFLICT"));
});

test("only source may cancel; cancellation frees reservation and never moves the worker",async()=>{
  const {db,run,one,person,req}=setup();
  await requestTransfer(run,a,req);
  await assert.rejects(decideTransfer(run,b,req.orderId,"CANCEL"),reason("FORBIDDEN"));
  assert.deepEqual(await decideTransfer(run,a,req.orderId,"CANCEL"),{status:"CANCELLED"});
  assert.deepEqual(await decideTransfer(run,a,req.orderId,"CANCEL"),{status:"CANCELLED"});
  assert.equal(person(one).projectLocationId,"A");
  assert.equal(db.has("test/changes"),false);
  await requestTransfer(run,a,{...req,orderId:"new-order-after-cancellation"});
});
