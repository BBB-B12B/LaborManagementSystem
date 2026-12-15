/** Explicit local emulator acceptance; never load credentials or query a real project. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';

const projectId = 'demo-lms-login-email';
const authHost = '127.0.0.1:46999';
const firestoreHost = '127.0.0.1:46880';

test('LMS login identifiers, onboarding and ownership in local emulators', async t => {
  assert.equal(process.env.FIREBASE_PROJECT_ID, projectId);
  assert.equal(process.env.FIREBASE_EMULATOR_ENABLED, 'true');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, authHost);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, firestoreHost);
  for (const key of ['FIREBASE_SERVICE_ACCOUNT_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'FIREBASE_CONFIG', 'K_SERVICE'])
    assert.ok(!process.env[key], 'Refusing credentialed run');
  process.env.LMS_LOGIN_EMAIL_ENABLED = 'true';

  const { default: admin, auth, db } = await import('../src/config/firebase');
  const { userService } = await import('../src/services/auth/UserService');
  const { confirmLoginEmail } = await import('../src/services/auth/LoginEmail');
  const { default: authRoutes } = await import('../src/api/routes/auth.routes');
  const app = express().use(express.json()).use('/api/auth', authRoutes);
  const pass = 'OnlyForLocal-LMS-42!';
  const fixture = (employeeId: string, username: string, email?: string) => ({
    employeeId, username, email, password: pass, roleId: 'FM', department: 'HO' as const,
    projectLocationIds: ['qa-site-a'], name: 'Synthetic fixture', startDate: new Date(), isActive: true,
  });
  const login = (username: string, password = pass) =>
    request(app).post('/api/auth/login').send({ username, password });
  const create = (id: string, username: string, email?: string) =>
    userService.createUser(fixture(id, username, email), 'synthetic-admin');
  const bindRef = (uid: string) => db.collection('lmsPrivateLoginEmailBindings').doc(uid);
  const enrolment = async (uid: string) => {
    const rec = (await bindRef(uid).get()).data();
    assert.ok(rec?.email && rec.enrollmentId);
    return { email: rec.email as string, enrollmentId: rec.enrollmentId as string };
  };
  const prove = async (uid: string) => {
    const rec = await enrolment(uid);
    await confirmLoginEmail(db, uid, rec.email, rec.enrollmentId);
  };
  const exchange = async (token: string) => {
    const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=local-only`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, returnSecureToken: true }),
    });
    assert.equal(response.status, 200);
    return (await response.json() as { idToken: string }).idToken;
  };
  const authCheck = (value: { status?: number }) =>
    !!value && (value.status === 409);
  let idToken = '';

  try {
    await t.test('option and existing usernames remain compatible while rollout flag is off', async () => {
      process.env.LMS_LOGIN_EMAIL_ENABLED = 'false';
      try {
        await create('LEGACY', 'legacy-user');
        await create('AT-LEGACY', 'legacy.name@example.invalid');
        assert.equal((await request(app).get('/api/auth/login-options')).body.data.emailEnabled, false);
        assert.equal((await login('legacy-user')).status, 200);
        assert.equal((await login('legacy.name@example.invalid')).status, 200);
        await assert.rejects(create('OFF', 'off-user', 'off@example.invalid'), { statusCode: 400 });
      } finally {
        process.env.LMS_LOGIN_EMAIL_ENABLED = 'true';
      }
    });
    await t.test('new account requires a valid email; pending email cannot log in', async () => {
      assert.equal((await request(app).get('/api/auth/login-options')).body.data.emailEnabled, true);
      await assert.rejects(create('NOEMAIL', 'new-user'), { statusCode: 400 });
      await assert.rejects(create('BAD', 'new-user', 'not-an-email'), { statusCode: 400 });
      await create('A', 'qa-company-user', '  QA.Alias@Example.Invalid  ');
      assert.equal((await login('qa.alias@example.invalid')).status, 401);
      assert.equal((await login('qa-company-user')).status, 200);
      const profile = (await db.collection('users').doc('A').get()).data()!;
      assert.equal(profile.email, undefined);
      assert.equal(profile.emailVerified, undefined);
      assert.equal(profile.password, undefined);
    });
    await t.test('verified email and Username exchange into the same UID and scope without a new profile', async () => {
      const before = (await db.collection('users').count().get()).data().count;
      await prove('A');
      const [byEmail, byUsername] = await Promise.all([
        login(' QA.ALIAS@EXAMPLE.INVALID '), login('qa-company-user'),
      ]);
      assert.equal(byEmail.status, 200);
      assert.equal(byUsername.status, 200);
      assert.deepEqual(byEmail.body.data.user, byUsername.body.data.user);
      assert.deepEqual(byEmail.body.data.user.projectLocationIds, ['qa-site-a']);
      idToken = await exchange(byEmail.body.data.token);
      const otherToken = await exchange(byUsername.body.data.token);
      assert.equal((await auth.verifyIdToken(idToken)).uid, 'A');
      assert.equal((await auth.verifyIdToken(otherToken)).uid, 'A');
      assert.equal((await db.collection('users').count().get()).data().count, before);
      assert.equal((await login('qa.alias@example.invalid', 'Wrong-password')).status, 401);
    });
    await t.test('authenticated client cannot read or edit a private email binding', async () => {
      const url = `http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/lmsPrivateLoginEmailBindings/A`;
      const headers = { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' };
      assert.equal((await fetch(url, { headers })).status, 403);
      assert.equal((await fetch(url, { method: 'PATCH', headers, body: JSON.stringify({ fields: {} }) })).status, 403);
    });
    await t.test('cross-kind collisions, case-normalized duplicates and concurrent registration reject', async () => {
      const conflict = { statusCode: 409 };
      await assert.rejects(create('DUP', 'duplicate-email', 'QA.ALIAS@example.invalid'), conflict);
      await assert.rejects(create('CROSS', 'qa.alias@example.invalid', 'different@example.invalid'), conflict);
      await assert.rejects(create('CROSS2', 'new-user-email', 'legacy.name@example.invalid'), conflict);
      const attempts = await Promise.allSettled([
        create('B1', 'second-user', 'race@example.invalid'),
        create('B2', 'third-user', 'RACE@example.invalid'),
      ]);
      assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
      const failure = attempts.find(r => r.status === 'rejected') as PromiseRejectedResult;
      assert.ok(authCheck({ status: failure.reason.statusCode }));
    });
    await t.test('a legacy user can add a pending email without re-registering, and keeps the Username', async () => {
      const before = (await db.collection('users').count().get()).data().count;
      await userService.updateUser('LEGACY', { email: 'legacy.alias@example.invalid' }, 'synthetic-admin');
      assert.equal((await login('legacy.alias@example.invalid')).status, 401);
      await prove('LEGACY');
      const res = await login('legacy.alias@example.invalid');
      assert.equal(res.body.data.user.id, 'LEGACY');
      assert.equal((await login('legacy-user')).status, 200);
      assert.equal((await login('legacy.name@example.invalid')).status, 200);
      assert.equal((await db.collection('users').count().get()).data().count, before);
    });
    await t.test('new enrolment invalidates the old address and old proof; disablement rejects both entries', async () => {
      const old = await enrolment('A');
      await userService.updateUser('A', { email: 'changed@example.invalid' }, 'synthetic-admin');
      assert.equal((await login(old.email)).status, 401);
      assert.equal((await login('changed@example.invalid')).status, 401);
      await userService.updateUser('A', { email: old.email }, 'synthetic-admin');
      await assert.rejects(confirmLoginEmail(db, 'A', old.email, old.enrollmentId));
      await prove('A');
      assert.equal((await login(old.email)).status, 200);
      await userService.updateUser('A', { isActive: false }, 'synthetic-admin');
      assert.equal((await login(old.email)).status, 401);
      assert.equal((await login('qa-company-user')).status, 401);
    });
  } finally {
    await admin.app().delete();
  }
});
