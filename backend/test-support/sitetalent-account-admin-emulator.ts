/** Synthetic HTTP acceptance. Refuses to start without loopback-only emulators. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';

const project = 'labor-management-system-33b06';
const authHost = '127.0.0.1:47999';
const dbHost = '127.0.0.1:47880';
const admin = 'QA-ACCOUNT-ADMIN';
const eligible = 'QA-ACCOUNT-FM';
const allowed = 'QA-ACCOUNT-PROJECT';
const old = 'QA-ACCOUNT-OLD';
const outside = 'QA-ACCOUNT-OUTSIDE';
const inactive = 'QA-ACCOUNT-INACTIVE';
const config = [allowed,inactive].join(',');
const password = 'Synthetic-Local-Only-79';

async function main() {
  assert.equal(process.env.FIREBASE_PROJECT_ID, project);
  assert.equal(process.env.FIREBASE_EMULATOR_ENABLED, 'true');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, authHost);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, dbHost);
  for (const key of ['GOOGLE_APPLICATION_CREDENTIALS','FIREBASE_SERVICE_ACCOUNT_KEY','FIREBASE_CONFIG','K_SERVICE'])
    assert.ok(!process.env[key]);
  Object.assign(process.env, {
    LMS_SITETALENT_OWNER_UIDS: admin,
    LMS_SITETALENT_ACCOUNT_ADMIN_UIDS: admin,
    LMS_SITETALENT_OWNER_PROJECT_IDS: config,
    LMS_SITETALENT_REGISTRATION_ENABLED: 'true',
    LMS_SITETALENT_PARALLEL_PROJECT_READ_ENABLED: 'true',
  });
  const { db, auth } = await import('../src/config/firebase');
  const { default: routes } = await import('../src/api/routes/auth.routes');
  const server = express().use(express.json()).use('/api/auth', routes).listen(47103,'127.0.0.1');
  await once(server,'listening');

  const users = db.collection('users');
  const projects = db.collection('Project');
  const audit = db.collection('lmsPrivateSiteTalentAccountAudit');
  async function signIn(uid: string, roleId: string, ids: string[]) {
    const email = uid.toLowerCase() + '@example.invalid';
    await auth.createUser({ uid, password, email });
    await users.doc(uid).set({ employeeId: uid, username: uid.toLowerCase(), roleId, isActive: true, projectLocationIds: ids });
    const res = await fetch('http://' + authHost + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic', {
      method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ email,password,returnSecureToken:true }),
    });
    assert.equal(res.status,200);
    return (await res.json() as {idToken:string}).idToken;
  }
  async function api(name: string, token: string | null, body?: Record<string,unknown>) {
    const response = await fetch('http://127.0.0.1:47103/api/auth/sitetalent/' + name, {
      method: body ? 'POST' : 'GET',
      headers: {'Content-Type':'application/json', ...(token ? {Authorization:'Bearer ' + token} : {})},
      body: body ? JSON.stringify(body) : undefined,
    });
    return {status:response.status, body:await response.json() as {data?:{canManageSiteTalentAccounts?:boolean;code?:string;granted?:boolean}}};
  }
  const grant = (token: string, uid: string, projectLocationIds: string[]) =>
    api('project-grants', token, { uid, projectLocationIds });
  try {
    for (const id of [allowed,old,outside,inactive])
      await projects.doc(id).set({status:id === inactive ? 'ระงับชั่วคราว' : 'กำลังดำเนินการอยู่'});
    const token = await signIn(admin,'MD',[]);
    const other = await signIn(eligible,'FM',[old]);
    const catalog = await api('projects/query', token, {ids:[allowed,outside]});
    assert.equal(catalog.status,200);
    assert.deepEqual((catalog.body.data as unknown as {projects:{id:string}[]}).projects.map(row => row.id),[allowed]);
    await users.doc('QA-ACCOUNT-GOD').set({roleId:'GOD',isActive:true,projectLocationIds:[]});
    assert.equal((await api('scope', token)).body.data?.canManageSiteTalentAccounts,true);
    assert.equal((await api('scope', other)).body.data?.canManageSiteTalentAccounts,false);
    assert.equal((await grant(other,eligible,[allowed])).status,403);
    assert.equal((await grant(token,eligible,[outside])).status,403);
    assert.equal((await grant(token,eligible,[inactive])).status,403);
    assert.equal((await grant(token,'QA-ACCOUNT-GOD',[allowed])).status,409);
    assert.equal((await grant(token,admin,[allowed])).status,400);
    assert.equal((await grant(token,eligible,[allowed,allowed])).body.data?.granted,true);
    assert.equal((await grant(token,eligible,[allowed])).body.data?.granted,true);
    assert.deepEqual((await users.doc(eligible).get()).data()?.projectLocationIds,[old,allowed]);
    assert.equal((await users.doc(admin).get()).data()?.roleId,'MD');
    assert.equal((await audit.where('targetUid','==',eligible).get()).size,1);
    const invite = {mode:'create',email:'qa-account-new@example.invalid',employeeId:'QA-ACCOUNT-NEW',department:'HO',
      roleId:'FM',projectLocationIds:[allowed],emailVerifiedOutOfBand:true};
    assert.equal((await api('invitations', token, {...invite,roleId:'GOD'})).status,400);
    assert.equal((await api('invitations', token, {...invite,projectLocationIds:[outside]})).status,403);
    const issued = await api('invitations', token, invite);
    assert.equal(issued.status,201);
    const enrollment = {code:issued.body.data?.code,email:invite.email,username:'qa-account-new',name:'Synthetic Test',password};
    process.env.LMS_SITETALENT_ACCOUNT_ADMIN_UIDS = '';
    assert.equal((await api('enroll', null, enrollment)).status,400);
    assert.equal((await grant(token,eligible,[allowed])).status,403);
    process.env.LMS_SITETALENT_ACCOUNT_ADMIN_UIDS = admin;
    assert.equal((await api('enroll', null, enrollment)).status,201);
    assert.equal((await api('enroll', null, enrollment)).status,400);
    const created = (await users.doc(invite.employeeId).get()).data();
    assert.equal(created?.roleId,'FM');
    assert.deepEqual(created?.projectLocationIds,[allowed]);
    assert.equal((await audit.where('targetUid','==',invite.employeeId).get()).size,1);
    console.log('PASS SiteTalent account admin HTTP: exact operator, project boundaries, role boundaries, idempotent add-only grant, audited invitation, revoked issuer, one-time redemption');
  } finally {
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
