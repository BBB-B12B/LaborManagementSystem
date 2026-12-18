import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { acceptsSiteTalentStatusCheck } from "../src/services/auth/SiteTalentProjectStatus";
test("project proof is bound to one project, server key and a short validity window",()=>{
  const now=1_800_000_000_000,stamp="1800000000",id="P003",key="ab".repeat(32);
  const proof=stamp+"."+createHmac("sha256",Buffer.from(key,"hex"))
    .update(["sitetalent-project-status-v1",stamp,id].join("\n")).digest("hex");
  assert.equal(acceptsSiteTalentStatusCheck(id,proof,key,now),true);
  assert.equal(acceptsSiteTalentStatusCheck("P004",proof,key,now),false);
  assert.equal(acceptsSiteTalentStatusCheck(id,proof,key,now+31_000),false);
  assert.equal(acceptsSiteTalentStatusCheck(id,proof,undefined,now),false);
});
