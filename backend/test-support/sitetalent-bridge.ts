/** Full HTTP flow across two services with credential-free localhost emulators. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { readFileSync,writeFileSync } from 'node:fs';
import bcrypt from 'bcrypt';
import express from 'express';

const project='labor-management-system-33b06', authHost='127.0.0.1:46999', dbHost='127.0.0.1:46880';
const lms='http://127.0.0.1:46094', site='http://127.0.0.1:46095';
const username='new-fm', email='verified-fm@example.invalid', pass='OnlySynthetic99';
const flags=['GOOGLE_APPLICATION_CREDENTIALS','FIREBASE_SERVICE_ACCOUNT_KEY','FIREBASE_CONFIG','K_SERVICE'];
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
type Browser={cookie:string};
const clean=()=>({cookie:''});
async function request(b:Browser,path:string,data?:Record<string,string>) {
  const response=await fetch(site+path,{redirect:'manual',
    headers:{...(b.cookie?{Cookie:b.cookie}:{}),...(data?{Origin:site,'Content-Type':'application/x-www-form-urlencoded'}:{})},
    ...(data?{method:'POST',body:new URLSearchParams(data)}:{}),});
  const next=response.headers.getSetCookie().find(v=>v.startsWith('sitetalent_session='));
  if(next)b.cookie=next.split(';')[0];
  return response;
}
async function act(browser:Browser,action:string,data:Record<string,string>) {
  return request(browser,'/api/identity/'+action,data);
}
async function main() {
  assert.equal(process.env.FIREBASE_PROJECT_ID,project);
  assert.equal(process.env.FIREBASE_EMULATOR_ENABLED,'true');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,authHost);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST,dbHost);
  assert.ok(flags.every(key=>!process.env[key]));
  const {default:admin,db}=await import('../src/config/firebase');
  const {default:router}=await import('../src/api/routes/auth.routes');
  const siteDir=resolve('../..','site');
  const catalogTest=process.env.BRIDGE_PROJECT_CATALOG_TEST==='1';
  const dbPath=resolve(siteDir,'lib/ops-db.ts');
  const pristine=catalogTest?readFileSync(dbPath,'utf8'):undefined;
  if(pristine){
    const marker="let records: Buckets = new Map();";
    assert.equal(pristine.split(marker).length,2,'expected unmodified in-memory initializer');
    writeFileSync(dbPath,pristine.replace(marker,`let records: Buckets = new Map([["projects",new Map([
      ["qa-a",{id:"qa-a",name:"Local Alpha",legacySiteName:"Historical Alpha",active:true}],
      ["qa-b",{id:"qa-b",name:"Local Beta",active:true}]
    ])]]);`));
  }
  const backend=express().use(express.json()).use('/api/auth',router).listen(46094,'127.0.0.1');
  await once(backend,'listening');
  const app=spawn(process.execPath,[resolve(siteDir,'node_modules/next/dist/bin/next'),'dev','--hostname','127.0.0.1','--port','46095'],{
    cwd:siteDir,stdio:'inherit',env:{
      PATH:process.env.PATH,HOME:process.env.HOME,NEXT_TELEMETRY_DISABLED:'1',
      SITETALENT_IDENTITY_MODE:'lms',SITETALENT_AUTH_ORIGIN:site,SITETALENT_OPS_TEST_MODE:'memory',
      SITETALENT_ASSESSMENT_CODE_ONLY:'true',SITETALENT_COMPANY_NATIVE_LMS:'true',SITETALENT_LMS_ORIGIN:lms,
      SITETALENT_LMS_AUTH_EMULATOR_ORIGIN:'http://'+authHost,SITETALENT_LMS_FIREBASE_WEB_KEY:'synthetic-key',
      SITETALENT_LMS_GOD_UIDS:'BRIDGE-GOD',
      SITETALENT_LMS_OWNER_UIDS:'BRIDGE-MD,WRONG-ROLE',
      SITETALENT_LMS_PROJECT_CATALOG_ENABLED:catalogTest?'true':'false',
      SITETALENT_LMS_PROJECT_MAP:JSON.stringify([{lmsId:'LMS-A',siteTalentId:'qa-a'},{lmsId:'LMS-B',siteTalentId:'qa-b'}]),
    },
  });
  const users=db.collection('users');
  async function seed(id:string, roleId:string, projects:string[]) {
    await users.doc(id).set({username:id.toLowerCase(),employeeId:id,name:id,isActive:true,roleId,projectLocationIds:projects,
      department:'HO',passwordHash:await bcrypt.hash(pass,4)});
  }
  try {
    for(let i=0;;i++){
      if(i>=100||app.exitCode!==null) throw new Error('SiteTalent local server not available');
      try {if((await fetch(site+'/login',{signal:AbortSignal.timeout(2000)})).ok)break;}catch{}
      await delay(250);
    }
    if(catalogTest){
      for(const [id,name] of [['LMS-A','Authority Alpha'],['LMS-B','Authority Beta']])
        await db.collection('Project').doc(id).set({code:id,projectCode:id,referenceCode:'REF-'+id,projectName:name,department:'PD01',status:'กำลังดำเนินการอยู่'});
    }
    const login=(b:Browser,id:string,pwd=pass)=>act(b,'login',{username:id,password:pwd,next:'/assess'});
    await seed('BRIDGE-GOD','GOD',[]);
    await seed('LEGACY-AM','AM',['LMS-A']);
    await seed('OTHER-GOD','GOD',[]);
    await seed('BRIDGE-MD','MD',[]);
    await seed('OTHER-MD','MD',[]);
    await seed('WRONG-ROLE','FM',[]);
    const loginPage=await (await fetch(site+'/login')).text();
    assert.match(loginPage,/<input(?=[^>]*type="text")(?=[^>]*name="username")/);
    if(catalogTest){
      await db.collection('Project').doc('LMS-PRIVATE').set({code:'LMS-PRIVATE',projectCode:'PRIVATE',referenceCode:'REF-PRIVATE',projectName:'Unlinked LMS Project',department:'PD01',status:'กำลังดำเนินการอยู่'});
      const delegated=clean();
      const {stageLoginIdentifiers}=await import('../src/services/auth/LoginEmail');
      await db.runTransaction(tx=>stageLoginIdentifiers(db,tx,'BRIDGE-MD',undefined,'bridge-md','md@example.invalid',true));
      for(const identifier of ['bridge-md','md@example.invalid']){
        const direct=await fetch(lms+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:identifier,password:pass})});
        assert.equal(direct.status,200);
        const result=(await direct.json()).data;
        assert.equal(result.user.id,'BRIDGE-MD');
        assert.equal(result.user.roleCode,'MD');
        const exchange=await fetch('http://'+authHost+'/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=synthetic-key',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:result.token,returnSecureToken:true})});
        assert.equal(exchange.status,200);
        const authorization='Bearer '+(await exchange.json()).idToken;
        const catalog=await fetch(lms+'/api/auth/sitetalent/projects/query',{method:'POST',headers:{'Content-Type':'application/json',Authorization:authorization},body:JSON.stringify({ids:['LMS-A','LMS-B','LMS-PRIVATE']})});
        assert.equal(catalog.status,200);
        assert.deepEqual((await catalog.json()).data.projects.map((project:{id:string})=>project.id).sort(),['LMS-A','LMS-B']);
        const invitation=await fetch(lms+'/api/auth/sitetalent/invitations',{method:'POST',headers:{'Content-Type':'application/json',Authorization:authorization},body:'{}'});
        assert.equal(invitation.status,403);
        assert.equal((await login(delegated,identifier)).headers.get('location'),site+'/assess');
      }
      const delegatedPage=await (await request(delegated,'/accounts')).text();
      assert.match(delegatedPage,/Authority Alpha/);
      assert.match(delegatedPage,/Authority Beta/);
      assert.doesNotMatch(delegatedPage,/action="\/api\/identity\/lms-invite"/);
      assert.match((await act(delegated,'lms-invite',{})).headers.get('location')??'',/\/accounts\?error=/);
      assert.match((await login(clean(),'other-md')).headers.get('location')??'',/\/login\?error=/);
      assert.match((await login(clean(),'wrong-role')).headers.get('location')??'',/\/login\?error=/);
      await users.doc('BRIDGE-MD').update({isActive:false});
      assert.equal((await request(delegated,'/accounts')).headers.get('location'),'/login');
      console.log('PASS delegated MD: same account and MD role in LMS; SiteTalent-only administration; unlinked projects, invitations, unrelated and disabled accounts denied');
    }
    const root=clean();
    const god=await login(root,'bridge-god');
    assert.equal(god.status,303);
    assert.equal(god.headers.get('location'),site+'/assess');
    if(catalogTest){
      const view=await (await request(root,'/accounts')).text();
      assert.match(view,/Authority Alpha/);
      assert.match(view,/project-management\/\?editor=create/);
      assert.match(view,/editor=edit(?:&amp;|&)projectId=LMS-A/);
      assert.doesNotMatch(view,/action="\/api\/identity\/project-save"/);
      assert.match((await act(root,'project-save',{id:'qa-a',name:'No local overwrite',active:'yes'})).headers.get('location')??'',/\/accounts\?error=/);
      await db.collection('Project').doc('LMS-A').update({projectName:'Renamed in LMS',projectCode:'BUS-RENAME',department:'PD02'});
      const fresh=await (await request(root,'/accounts')).text();
      assert.match(fresh,/Renamed in LMS/);assert.match(fresh,/BUS-RENAME/);assert.match(fresh,/PD02/);
      assert.match(fresh,/editor=edit(?:&amp;|&)projectId=LMS-A/);
      assert.doesNotMatch(fresh,/No local overwrite/);
      assert.doesNotMatch(fresh,/Authority Alpha/);
      assert.match(await (await request(root,'/operations')).text(),/Renamed in LMS/);
      console.log('PASS catalog: LMS edit appears on both SiteTalent pages under the same stable ID; form only opens native editor');
    }else for(const id of ['qa-a','qa-b']) {
      const saved=await act(root,'project-save',{id,name:id,active:'yes'});
      assert.equal(saved.headers.get('location'),site+'/accounts?notice='+encodeURIComponent('บันทึกโครงการแล้ว'));
    }
    const other=await login(clean(),'other-god');
    assert.match(other.headers.get('location')??'',/\/login\?error=/);
    const inviteRes=await act(root,'lms-invite',{mode:'create',email,employeeId:'BRIDGE-FM',roleId:'FM',department:'HO',projectLocationIds:'LMS-A',verified:'yes'});
    const regex=/<code>([\w-]{43})<\/code>/;
    const code=(await inviteRes.text()).match(regex)?.[1];
    assert.ok(code);
    const signupPage=await (await request(clean(),'/register')).text();
    assert.ok(signupPage.includes('name="username"')&&signupPage.includes('name="email"'));
    const form={username,email,code,password:pass,confirmPassword:pass,displayName:'Synthetic FM',roleId:'GOD',projectLocationIds:'LMS-B'};
    const created=await act(clean(),'register',form);
    assert.match(created.headers.get('location')??'',/\/login\?notice=/);
    const replay=await act(clean(),'register',form);
    assert.match(replay.headers.get('location')??'',/\/register\?error=/);
    assert.equal((await users.count().get()).data().count,7);
    const worker=(await users.doc('BRIDGE-FM').get()).data();
    assert.equal(worker?.username,username);
    assert.equal(worker?.roleId,'FM');
    assert.deepEqual(worker?.projectLocationIds,['LMS-A']);
    assert.equal(typeof worker?.passwordHash,'string');
    assert.equal(worker?.password,undefined);
    console.log('PASS 1: SiteTalent registration stores Username in one LMS account; validated invite, replay denial, protected role');
    const farmer=clean(), alternate=clean();
    for(const [b,id] of [[farmer,username],[alternate,email]] as const) {
      const signed=await login(b,id);
      assert.equal(signed.headers.get('location'),site+'/assess');
      assert.ok(b.cookie.startsWith('sitetalent_session='));
      assert.match(await (await request(b,'/assess')).text(),/ผู้เสนอประเมิน/);
      assert.equal((await request(b,'/api/workforce/roster?projectId=qa-a&kind=COMPANY')).status,403);
      assert.equal((await request(b,'/api/assessment/queue?projectId=qa-a&type=SKILLS')).status,403);
      const search=await fetch(site+'/api/assessment/search-workers',{method:'POST',headers:{
        Cookie:b.cookie, Origin:site, 'Content-Type':'application/json'
      },body:JSON.stringify({projectId:'qa-a',query:''})});
      assert.equal(search.status,200);
    }
    console.log('PASS 2: original Username or verified Email sign in to SiteTalent; FM can search, cannot manage or approve');
    const member=clean();
    assert.equal((await login(member,'legacy-am')).headers.get('location'),site+'/assess');
    const companyTemplate=await request(member,'/api/workforce/template?kind=COMPANY');
    assert.equal(companyTemplate.status,303);
    assert.equal(companyTemplate.headers.get('location'),'https://labor-management-system-33b06.web.app/dc-management/');
    const contractorTemplate=await request(member,'/api/workforce/template?kind=CONTRACTOR');
    assert.equal(contractorTemplate.status,200);
    assert.ok(contractorTemplate.headers.get('content-type')?.includes('spreadsheetml'));
    console.log('PASS 5: Company template uses native LMS handoff, Contractor template remains a SiteTalent XLSX');
    const linkEmail='existing-am@example.invalid';
    const linkRes=await act(root,'lms-invite',{mode:'link',email:linkEmail,uid:'LEGACY-AM',verified:'yes'});
    const linkCode=(await linkRes.text()).match(regex)?.[1];
    assert.ok(linkCode);
    assert.match((await act(clean(),'register',{username:'legacy-am',email:linkEmail,code:linkCode,password:pass,confirmPassword:pass})).headers.get('location')??'',/\/login\?notice=/);
    assert.equal((await login(clean(),linkEmail)).headers.get('location'),site+'/assess');
    assert.equal((await users.count().get()).data().count,7);
    if(catalogTest){
      await db.collection('Project').doc('LMS-B').update({status:'ระงับชั่วคราว'});
      assert.doesNotMatch(await (await request(root,'/operations')).text(),/Authority Beta/);
      await db.collection('Project').doc('LMS-B').update({status:'กำลังดำเนินการอยู่'});
      assert.match(await (await request(root,'/operations')).text(),/Authority Beta/);
    }
    await users.doc('LEGACY-AM').update({projectLocationIds:['LMS-B']});
    const denied=await request(member,'/api/assessment/queue?projectId=qa-a&type=SKILLS');
    assert.equal(denied.status,403);
    assert.equal((await request(member,'/api/assessment/queue?projectId=qa-b&type=SKILLS')).status,200);
    await users.doc('BRIDGE-FM').update({isActive:false});
    assert.equal((await act(farmer,'activity',{ageMs:'0'})).status,401);
    assert.equal((await request(alternate,'/api/workforce/roster?projectId=qa-a&kind=COMPANY')).status,401);
    console.log('PASS 3: existing LMS user links Email to the same UID; updated site and disabled state take effect');
    for(const action of ['passkey-login-start','passkey-enroll-start','owner-setup','password','user-save']) {
      assert.equal((await act(root,action,{})).status,404);
    }
    await act(root,'logout',{});
    assert.equal((await request(root,'/operations')).headers.get('location'),'/login');
    console.log('PASS 4: LMS cutover rejects old credential entry points; logout revokes the SiteTalent session');
  } finally {
    app.kill('SIGTERM');backend.close();await admin.app().delete();
    if(pristine)writeFileSync(dbPath,pristine);
  }
}
void main().catch(e=>{console.error(e instanceof Error?e.stack:'integration failed');process.exitCode=1;});
