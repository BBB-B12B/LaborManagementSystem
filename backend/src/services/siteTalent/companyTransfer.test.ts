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
  db.set("projectLocations/A",{isActive:true,status:"active",department:"OLD"});
  db.set("projectLocations/B",{isActive:true,status:"active",department:"NEW"});
  let queue: Promise<unknown> = Promise.resolve();
  const run: SharedRun = fn => {
    const result = queue.then(async()=>{
      const copy = structuredClone(db);
      const result = await fn({
        get:async <T>(collection:string,id:string) => copy.get(row(collection,id)) as T | undefined,
        put:(c,i,value)=>{ copy.set(row(c,i),value); },
        patch:(c,i,value)=>{ copy.set(row(c,i),{...copy.get(row(c,i)),...value}); },
        remove:(c,i)=>{ copy.delete(row(c,i)); },
      });
      db.clear(); copy.forEach((v,k)=>db.set(k,v)); return result;
    });
    queue = result.catch(()=>{}); return result;
  };
  const person = (k:string) => db.get(k) as {projectLocationId:string; department:string; dailyWageRate:number};
  return {db,run,one,two,person,req:{orderId:"test-1",source:"A",destination:"B",members}};
}
const a = {id:"ADMIN-A",allowedLmsSites:["A"]}, b = {id:"ADMIN-B",allowedLmsSites:["B"]};
const reason = (code:string) => (e:unknown) => e instanceof TransferConflict && e.code===code;

test("same LMS record: pending stays at source, destination acceptance updates the group once", async()=>{
  const {db,run,one,two,person,req}=setup();
  assert.deepEqual(await requestTransfer(run,a,req),{status:"PENDING"});
  assert.equal(person(one).projectLocationId,"A");
  await assert.rejects(decideTransfer(run,a,req.orderId,"ACCEPT"),reason("FORBIDDEN"));
  const receipts=await Promise.allSettled([decideTransfer(run,b,req.orderId,"ACCEPT"),decideTransfer(run,b,req.orderId,"ACCEPT")]);
  assert.equal(receipts.filter(r=>r.status==="fulfilled").length,1);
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
  db.set("projectLocations/B",{isActive:false,status:"active",department:"NEW"});
  await assert.rejects(decideTransfer(run,b,req.orderId,"ACCEPT"),reason("CONFLICT"));
  assert.equal(person(one).projectLocationId,"A");
});
