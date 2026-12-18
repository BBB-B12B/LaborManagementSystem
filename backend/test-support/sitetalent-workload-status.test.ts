import assert from 'node:assert/strict';
import { acceptsSiteTalentWorkload, STATUS_AUDIENCE } from '../src/services/auth/SiteTalentWorkloadStatus';
async function test(){
  const sub='123456789012345678901', token='fake.header.signature';
  const good=async (given:string,audience:string)=>{
    assert.equal(given,token);
    assert.equal(audience,STATUS_AUDIENCE);
    return sub;
  };
  assert.equal(await acceptsSiteTalentWorkload(token,sub,good),true);
  assert.equal(await acceptsSiteTalentWorkload(token,sub,async()=> '99999999999999999999'),false);
  assert.equal(await acceptsSiteTalentWorkload(token,'',good),false);
  assert.equal(await acceptsSiteTalentWorkload(undefined,sub,good),false);
  assert.equal(await acceptsSiteTalentWorkload(token,sub,async()=> {throw new Error('invalid audience');}),false);
  console.log('PASS status verifier requires Google verification, exact service subject and intended audience');
}
test().catch(e=>{console.error(e);process.exitCode=1;});
