import { departmentCode, siteTalentHomeProject } from './SiteTalentDepartmentPolicy';
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import type { Transaction } from 'firebase-admin/firestore';
import { auth, db } from '../../config/firebase';
import { userConverter, type User } from '../../models/User';
import { AppError } from '../../api/middleware/errorHandler';
import { normalizeLoginEmail, normalizeUsername, stageLoginIdentifiers } from './LoginEmail';
import { userService } from './UserService';
import { accountAdminProjectIds, accountAdminScope, activeProject, mergeAccountAdminGrants, validAccountAdminId } from './SiteTalentAccountAdminPolicy';

const PROJECT = 'labor-management-system-33b06';
const ISSUER = `https://securetoken.google.com/${PROJECT}`;
const INVITES = 'lmsPrivateSiteTalentInvitations';
const TOKEN = /^[A-Za-z0-9._-]{24,8192}$/;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;
const NEW_USERNAME = /^[a-z0-9._-]{3,20}$/;
const EMPLOYEE = /^[A-Z0-9-]{3,20}$/;
const ACCOUNT_AUDIT = 'lmsPrivateSiteTalentAccountAudit';
const HOURS = 24 * 60 * 60 * 1000;
export const siteTalentRegistrationEnabled = () => process.env.LMS_SITETALENT_REGISTRATION_ENABLED === 'true';

const unavailable = () => new AppError('SiteTalent registration unavailable', 404);
const cannotRegister = () => new AppError('ตรวจสอบข้อมูลหรือรหัสเชิญไม่ได้ กรุณาติดต่อผู้ดูแล LMS', 400);
const denied = () => new AppError('LMS account unavailable for SiteTalent', 401);

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

const siteTalentOwnerUids = () => (process.env.LMS_SITETALENT_OWNER_UIDS ?? '').split(',').map(x => x.trim());

export async function readSiteTalentScope(idToken: string) {
  if (!TOKEN.test(idToken)) throw denied();
  const claims = await auth.verifyIdToken(idToken, true).catch(() => { throw denied(); });
  if (claims.aud !== PROJECT || claims.iss !== ISSUER || !IDENTIFIER.test(claims.uid) ||
      !Number.isSafeInteger(claims.exp)) throw denied();
  const profile = await db.collection('users').doc(claims.uid)
    .get();
  const raw = profile.data();
  if (!raw || raw.isActive !== true || raw.isDeleted === true ||
      (raw.roleId !== 'GOD' && raw.roleId !== 'AM' && raw.roleId !== 'FM' &&
       !(raw.roleId === 'MD' && siteTalentOwnerUids().includes(claims.uid))) ||
      !Array.isArray(raw.projectLocationIds) || raw.projectLocationIds.length > 100 ||
      !raw.projectLocationIds.every((id: unknown) => typeof id === 'string' && IDENTIFIER.test(id))) throw denied();
  const accountAdminProjectIds = [...accountAdminScope(claims.uid, raw, process.env)];
  return {
    uid: claims.uid, aud: claims.aud, iss: claims.iss, exp: claims.exp,
    roleId: raw.roleId as 'GOD' | 'AM' | 'FM' | 'MD',
    projectLocationIds: raw.projectLocationIds as string[],
    siteTalentDepartment: departmentCode(raw.department),
    siteTalentHomeProjectId: siteTalentHomeProject(raw.siteTalentHomeProjectId, raw.projectLocationIds),
    canManageSiteTalentAccounts: accountAdminProjectIds.length > 0,
    accountAdminProjectIds,
    username: typeof raw.username === 'string' ? raw.username.slice(0, 254) : '',
    name: typeof raw.name === 'string' ? raw.name.slice(0, 120) : '',
  };
}

const forbidden = () => new AppError('SiteTalent system administrator required', 403);

async function assertManagedProjects(tx: Transaction, uid: string, ids: string[]) {
  const admin = await tx.get(db.collection('users').doc(uid));
  const configured = accountAdminScope(uid, admin.data(), process.env);
  if (!ids.length || !ids.every(id => configured.has(id))) throw forbidden();
  const projects = await Promise.all(ids.map(id => tx.get(db.collection('Project').doc(id))));
  if (!projects.every(snapshot => activeProject(snapshot.data()))) throw forbidden();
}

export async function grantSiteTalentProjects(idToken: string, input: Record<string, unknown>) {
  const actor = await readSiteTalentScope(idToken);
  if (!actor.canManageSiteTalentAccounts) throw forbidden();
  const { uid, projectLocationIds } = input;
  const ids = accountAdminProjectIds(projectLocationIds);
  if (Object.keys(input).length !== 2 || !validAccountAdminId(uid) || uid === actor.uid || !ids)
    throw new AppError('Invalid project grant', 400);

  const target = db.collection('users').doc(uid);
  const audit = db.collection(ACCOUNT_AUDIT).doc();
  await db.runTransaction(async tx => {
    await assertManagedProjects(tx, actor.uid, ids);
    const snapshot = await tx.get(target);
    const grant = mergeAccountAdminGrants(snapshot.data(), ids);
    if (!grant) throw new AppError('LMS account is not eligible for this grant', 409);
    if (!grant.added.length) return;
    const now = new Date();
    tx.update(target, { projectLocationIds: grant.next, updatedBy: actor.uid, updatedAt: now });
    tx.create(audit, { action: 'grant-projects', actorUid: actor.uid, targetUid: uid, projectLocationIds: grant.added, createdAt: now });
  });
  return { granted: true };
}

type Invite = {
  email: string; issuedBy: string; issuedAt: number; expiresAt: number; consumedAt?: number; delegated?: true;
} & ({
  mode: 'create'; employeeId: string; department: string; roleId: 'AM' | 'FM'; projectLocationIds: string[];
} | { mode: 'link'; uid: string });

/** Single-use invitation delivered privately after the administrator independently verifies the recipient's email. */
export async function issueSiteTalentInvitation(idToken: string, input: Record<string, unknown>) {
  if (!siteTalentRegistrationEnabled()) throw unavailable();
  const actor = await readSiteTalentScope(idToken);
  const owners = (process.env.LMS_SITETALENT_GOD_UIDS ?? '').split(',').map(x => x.trim());
  const god = actor.roleId === 'GOD' && owners.includes(actor.uid);
  const delegated = !god && actor.canManageSiteTalentAccounts && input.mode === 'create';
  if (!god && !delegated) throw forbidden();
  const email = normalizeLoginEmail(input.email);
  if (!email || input.emailVerifiedOutOfBand !== true) throw cannotRegister();
  const now = Date.now();
  const common = { email, issuedBy: actor.uid, issuedAt: now, expiresAt: now + HOURS };
  let invitation: Invite;
  if (input.mode === 'link') {
    if (typeof input.uid !== 'string' || !IDENTIFIER.test(input.uid)) throw cannotRegister();
    const user = (await db.collection('users').doc(input.uid).get()).data();
    if (!user || user.isActive !== true || user.isDeleted === true) throw cannotRegister();
    invitation = { ...common, mode:'link', uid:input.uid };
  } else {
    const employeeId = typeof input.employeeId === 'string' ? input.employeeId.trim().toUpperCase() : '';
    const department = input.department;
    const roleId = input.roleId;
    const ids = input.projectLocationIds;
    if (input.mode !== 'create' || !EMPLOYEE.test(employeeId) || typeof department !== 'string' ||
        !['PD01','PD02','PD03','PD04','PD05','HO','WH'].includes(department) ||
        (roleId !== 'AM' && roleId !== 'FM') || !Array.isArray(ids) || !ids.length || ids.length > 40 ||
        !ids.every(id => typeof id === 'string' && IDENTIFIER.test(id))) throw cannotRegister();
    invitation = { ...common, mode:'create', employeeId, department, roleId, projectLocationIds:[...new Set(ids)] };
  }
  const code = randomBytes(32).toString('base64url');
  const inviteRef = db.collection(INVITES).doc(digest(code));
  if (delegated && invitation.mode === 'create') {
    const createInvite = invitation;
    await db.runTransaction(async tx => {
      await assertManagedProjects(tx, actor.uid, createInvite.projectLocationIds);
      const users = db.collection('users');
      const [profile, duplicates] = await Promise.all([
        tx.get(users.doc(createInvite.employeeId)),
        Promise.all(['employeeId','Employeeid'].map(field =>
          tx.get(users.where(field, '==', createInvite.employeeId).select().limit(1)))),
      ]);
      if (profile.exists || duplicates.some(result => !result.empty)) throw cannotRegister();
      tx.create(inviteRef, { ...createInvite, delegated: true });
    });
  } else {
    await inviteRef.create(invitation);
  }
  return { code, expiresAt:invitation.expiresAt };
}

export async function redeemSiteTalentInvitation(input: Record<string, unknown>) {
  if (!siteTalentRegistrationEnabled()) throw unavailable();
  const { code, password } = input;
  const email = normalizeLoginEmail(input.email);
  const username = typeof input.username === 'string' ? normalizeUsername(input.username) : '';
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code) || !email || !username ||
      username.length > 254 || typeof password !== 'string' || !password || Buffer.byteLength(password) > 72)
    throw cannotRegister();
  const ref = db.collection(INVITES).doc(digest(code));
  const observed = (await ref.get()).data() as Invite | undefined;
  if (!observed || observed.email !== email || observed.consumedAt || observed.expiresAt <= Date.now())
    throw cannotRegister();

  let verifiedHash: string;
  let uid: string;
  if (observed.mode === 'link') {
    uid = observed.uid;
    const old = await userService.getById(uid);
    if (!old?.isActive || old.isDeleted || normalizeUsername(old.username) !== username ||
        !(await userService.verifyPassword(uid,password))) throw cannotRegister();
    verifiedHash = old.passwordHash;
  } else {
    if (!NEW_USERNAME.test(username) || !name || name.length > 120 || password.length < 8 ||
        !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) throw cannotRegister();
    uid = observed.employeeId;
    verifiedHash = await bcrypt.hash(password, 10);
  }
  const users = db.collection('users');
  const userRef = users.doc(uid);
  await db.runTransaction(async tx => {
    const [pending, profile] = await Promise.all([tx.get(ref), tx.get(userRef)]);
    const invite = pending.data() as Invite | undefined;
    if (!invite || invite.mode !== observed.mode || invite.email !== email ||
        invite.expiresAt <= Date.now() || invite.consumedAt) throw cannotRegister();
    if (invite.mode === 'link') {
      const old = profile.data();
      if (invite.uid !== uid || !old || old.isActive !== true || old.isDeleted === true ||
          (old.passwordHash || old.Password || '') !== verifiedHash ||
          normalizeUsername(String(old.username || old.Username || '')) !== username) throw cannotRegister();
    } else {
      const already = await Promise.all(['employeeId','Employeeid'].map(field =>
        tx.get(users.where(field, '==', uid).select().limit(1))));
      if (uid !== invite.employeeId || profile.exists || already.some(s => !s.empty)) throw cannotRegister();
      if (invite.delegated) await assertManagedProjects(tx, invite.issuedBy, invite.projectLocationIds).catch((error: unknown) => {
        if (error instanceof AppError && error.statusCode === 403) throw cannotRegister();
        throw error;
      });
    }
    await stageLoginIdentifiers(db, tx, uid, observed.mode === 'link' ? username : undefined, username, email, true);
    const now = new Date();
    if (invite.mode === 'create') tx.create(userRef,userConverter.toFirestore({
      employeeId:uid, username, name, passwordHash:verifiedHash, roleId:invite.roleId,
      department:invite.department as User['department'], projectLocationIds:invite.projectLocationIds,
      isActive:true, startDate:now, createdAt:now, updatedAt:now, createdBy:invite.issuedBy, updatedBy:invite.issuedBy,
    }));
    if (invite.delegated && invite.mode === 'create') {
      tx.create(db.collection(ACCOUNT_AUDIT).doc(), {
        action: 'create-user', actorUid: invite.issuedBy, targetUid: uid,
        projectLocationIds: invite.projectLocationIds, createdAt: now,
      });
    }
    tx.update(ref,{ consumedAt:now.getTime() });
  });
  return { registered:true };
}
