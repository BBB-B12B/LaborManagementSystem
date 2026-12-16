/** Local-only HTTP acceptance through the actual LMS auth and project routes. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { parseProjectEditorLink } from '../../frontend/src/page-components/project-management/editorLink';

const project = 'labor-management-system-33b06';
const authHost = '127.0.0.1:47999';
const dbHost = '127.0.0.1:47880';
const appHost = 'http://127.0.0.1:47094';

async function main() {
  assert.equal(process.env.FIREBASE_PROJECT_ID, project);
  assert.equal(process.env.FIREBASE_EMULATOR_ENABLED, 'true');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, authHost);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, dbHost);
  for (const key of ['GOOGLE_APPLICATION_CREDENTIALS', 'FIREBASE_SERVICE_ACCOUNT_KEY', 'FIREBASE_CONFIG', 'K_SERVICE']) {
    assert.ok(!process.env[key]);
  }

  assert.deepEqual(parseProjectEditorLink({ editor:'create' }), { editor:'create' });
  assert.deepEqual(parseProjectEditorLink({ editor:'edit', projectId:'P101' }), { editor:'edit', projectId:'P101' });
  for (const bad of [
    { editor:'edit', projectId:['P101','P102'] }, { editor:'create', projectId:'P101' },
    { editor:'edit', projectId:'../unsafe' }, { editor:'edit', projectId:'__reserved__' },
    { editor:'https://example.invalid' }, { editor:'edit' },
  ]) assert.equal(parseProjectEditorLink(bad), null);

  const { auth, db } = await import('../src/config/firebase');
  const { default: authRoutes } = await import('../src/api/routes/auth.routes');
  // Project routing imports the task/support service, which requires After Sale
  // credentials at import time. No test may use that external SDK.
  const downstream = require.resolve('../src/config/firebaseProjectB');
  require.cache[downstream] = {
    id: downstream, filename: downstream, loaded: true,
    exports: {
      afterSaleDb: new Proxy({}, { get() { throw new Error('After Sale disabled in this test'); } }),
    },
  } as NodeModule;
  const { default: projectRoutes } = await import('../src/api/routes/project.routes');
  const { errorHandler } = await import('../src/api/middleware/errorHandler');
  const server = express().use(express.json())
    .use('/api/auth', authRoutes).use('/api/projects', projectRoutes).use(errorHandler)
    .listen(47094, '127.0.0.1');
  await once(server, 'listening');
  const pwd = 'Synthetic-Local-Only-79';
  async function seed(id: string, roleId: string, ids: string[]) {
    const uid = `QA-${id}`;
    const email = `${id.toLowerCase()}@example.invalid`;
    await auth.createUser({uid, email, password:pwd});
    await db.collection('users').doc(uid).set({
      username:id.toLowerCase(), employeeId:uid, name:id, isActive:true, roleId,
      projectLocationIds:ids, department:'HO',
    });
    const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email,password:pwd,returnSecureToken:true}),
    });
    assert.equal(response.status,200);
    return (await response.json() as {idToken:string}).idToken;
  }
  async function request(path: string, token: string, method='GET', data?: object) {
    const response = await fetch(appHost+path,{
      method, headers:{'Content-Type':'application/json',...(token ? {Authorization:`Bearer ${token}`} : {})},
      ...(data ? {body:JSON.stringify(data)} : {}),
    });
    return {status:response.status, cache:response.headers.get('cache-control'),
      body:response.headers.get('content-type')?.includes('application/json') ? await response.json() as any : null};
  }
  const bridge = '/api/auth/sitetalent/projects/query';
  const ask = (token:string, ids:unknown) => request(bridge,token,'POST',{ids});
  const status = 'กำลังดำเนินการอยู่';
  const dataFor = (id:string, ref:string) => ({code:id,projectName:`Synthetic ${id}`,referenceCode:ref,projectCode:id,department:'HO',status});
  const create = (token:string, id:string, ref:string) => request('/api/projects',token,'POST',dataFor(id,ref));
  const save = (token:string,id:string, metadata:object) => request(`/api/projects/${id}`,token,'PUT',metadata);
  try {
    const owner = await seed('OWNER','GOD',[]);
    const outsider = await seed('OUTSIDER','GOD',[]);
    const am = await seed('AM','AM',['P101']);
    const fm = await seed('FM','FM',[]);
    process.env.LMS_SITETALENT_GOD_UIDS = 'QA-OWNER';
    delete process.env.LMS_SITETALENT_PROJECTS_ENABLED;
    assert.equal((await ask(owner,['P101'])).status,404);
    process.env.LMS_SITETALENT_PROJECTS_ENABLED = 'true';
    assert.equal((await ask('',['P101'])).status,401);
    assert.equal((await ask(outsider,['P101'])).status,403);
    assert.equal((await ask(owner,'P101')).status,400);
    assert.equal((await ask(owner,Array(101).fill('P101'))).status,400);
    assert.equal((await ask(owner,['__reserved__'])).status,400);

    const a = await create(owner,'P101','QA-REF-ONE');
    const b = await create(owner,'P102','QA-REF-TWO');
    assert.equal(a.status,201,JSON.stringify(a));
    assert.equal(b.status,201,JSON.stringify(b));
    const both = await ask(owner,['P101','P102','P103','P101']);
    assert.equal(both.cache,'private, no-store');
    assert.deepEqual(both.body.data.projects.map((row:any) => row.id),['P101','P102']);
    assert.deepEqual(Object.keys(both.body.data.projects[0]),[
      'id','projectName','projectCode','referenceCode','department','status','revision',
    ]);
    assert.deepEqual((await ask(am,['P101','P102'])).body.data.projects.map((row:any) => row.id),['P101']);
    assert.deepEqual((await ask(fm,['P101','P102'])).body.data.projects,[]);
    const activeUsers = db.collection('users');
    await activeUsers.doc('QA-AM').update({projectLocationIds:['P102']});
    assert.deepEqual((await ask(am,['P101','P102'])).body.data.projects.map((row:any) => row.id),['P102']);
    await activeUsers.doc('QA-AM').update({isActive:false});
    assert.equal((await ask(am,['P102'])).status,401);
    assert.equal((await request('/api/auth/sitetalent/projects/P101',owner,'PUT',{})).status,404);

    const firstRevision = a.body.data.revision;
    const nativeDetail = await request('/api/projects/P101',owner);
    assert.equal(nativeDetail.body.data.revision,firstRevision);
    const suspended = 'ระงับชั่วคราว';
    const changed = await save(owner,'P101',{projectName:'New LMS name',status:suspended,revision:firstRevision});
    assert.equal(changed.status,200,JSON.stringify(changed));
    const updated = (await ask(owner,['P101'])).body.data.projects[0];
    assert.equal(updated.projectName,'New LMS name');
    assert.equal(updated.status,suspended);
    assert.notEqual(updated.revision,firstRevision);
    assert.equal((await save(owner,'P101',{projectName:'Stale name',revision:firstRevision})).status,409);
    assert.equal((await save(owner,'P101',{projectName:'No revision'})).status,409);
    assert.equal((await save(owner,'P101',{status:'Invalid',revision:updated.revision})).status,400);
    assert.equal((await save(owner,'P101',{referenceCode:'QA-REF-TWO',revision:updated.revision})).status,409);
    assert.equal((await save(owner,'P101',{code:'P777',revision:updated.revision})).status,400);
    assert.equal((await ask(owner,['P101'])).body.data.projects[0].revision,updated.revision);
    const race = await Promise.all([
      save(owner,'P101',{referenceCode:'QA-RACE',revision:updated.revision}),
      save(owner,'P102',{referenceCode:'QA-RACE',revision:b.body.data.revision}),
    ]);
    assert.deepEqual(race.map(result=>result.status).sort(),[200,409]);
    assert.equal((await db.collection('Project').where('referenceCode','==','QA-RACE').get()).size,1);
    console.log('PASS: safe deep link parser, route gate, fresh scope, no bridge write, native revision/immutable ID/status/duplicate reference and race');
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

main().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
