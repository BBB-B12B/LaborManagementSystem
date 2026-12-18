import assert from "node:assert/strict";
import { test } from "node:test";
import { departmentCode, departmentReadOnlyRows, siteTalentHomeProject } from "../src/services/auth/SiteTalentDepartmentPolicy";

test("only canonical department IDs and an explicit legacy PD format are accepted",()=>{
  assert.equal(departmentCode(" pd-01 "),"PD01");
  assert.equal(departmentCode("PD02"),"PD02");
  assert.equal(departmentCode("PD010"),null);
  assert.equal(departmentCode("PD01 contractor"),null);
});
test("projects must share the exact department and still be active",()=>{
  const rows=[
    {id:"HOME",department:"PD01",status:"กำลังดำเนินการอยู่"},
    {id:"PEER",department:"PD-01",status:"กำลังดำเนินการอยู่"},
    {id:"OTHER",department:"PD02",status:"กำลังดำเนินการอยู่"},
    {id:"PAUSED",department:"PD01",status:"ระงับชั่วคราว"},
  ];
  assert.deepEqual(departmentReadOnlyRows("PD01",rows).map(r=>r.id),["HOME","PEER"]);
  assert.deepEqual(departmentReadOnlyRows(null,rows),[]);
});
test("home must be assigned; ambiguous or absent home is not guessed",()=>{
  assert.equal(siteTalentHomeProject("P003",["P019","P003"]),"P003");
  assert.equal(siteTalentHomeProject("P999",["P019","P003"]),null);
  assert.equal(siteTalentHomeProject(null,["P019","P019"]),"P019");
  assert.equal(siteTalentHomeProject(undefined,[]),null);
});
