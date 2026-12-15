/** Private LMS login aliases. Only the backend may read or write these collections. */
import { createHash, randomUUID } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { AppError } from '../../api/middleware/errorHandler';

export const loginEmailEnabled = () => process.env.LMS_LOGIN_EMAIL_ENABLED === 'true';
export const normalizeUsername = (value: string) =>
  value.trim().toLowerCase().replace(/[\u200B\u200C\u200D\uFEFF\u00AD]/g, '');

export function normalizeLoginEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 &&
    /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email) ? email : null;
}

type Claim = { usernameUid?: string; emailUid?: string; verified?: boolean };
const binding = (db: Firestore, uid: string) => db.collection('lmsPrivateLoginEmailBindings').doc(uid);
const claim = (db: Firestore, value: string) =>
  db.collection('lmsPrivateLoginIdentifierClaims').doc(createHash('sha256').update(value).digest('hex'));

export async function matchingUsernameIds(db: Firestore, username: string, tx?: Transaction) {
  const users = db.collection('users');
  const queries = ['username', 'UsernameLower'].map(field => users.where(field, '==', username).select().limit(2));
  const matches = await Promise.all(queries.map(q => tx ? tx.get(q) : q.get()));
  return new Set(matches.flatMap(snap => snap.docs.map(d => d.id)));
}

const conflict = () => new AppError('ชื่อผู้ใช้หรืออีเมลนี้ใช้กับบัญชีอื่นแล้ว', 409);

/** Must be called before the account transaction writes the user profile. */
export async function stageLoginIdentifiers(
  db: Firestore, tx: Transaction, uid: string,
  beforeUsername: string | undefined, afterUsername: string, newEmail: string | undefined, verifiedByBoundInvite = false
) {
  const beforeName = beforeUsername ? normalizeUsername(beforeUsername) : undefined;
  const priorEmail = newEmail === undefined ? undefined :
    (await tx.get(binding(db, uid))).data()?.email as string | undefined;
  // Claim every normalised username as well as email. The shared document serializes
  // competing create/rename/enrolment attempts, including an email-shaped username.
  const values = [...new Set([beforeName, afterUsername, priorEmail, newEmail].filter((v): v is string => !!v))];
  const docs = await Promise.all(values.map(v => tx.get(claim(db, v))));
  const incoming = [...new Set([afterUsername, newEmail].filter((v): v is string => !!v))];
  const raw = await Promise.all(incoming.map(value => matchingUsernameIds(db, value, tx)));
  const states = new Map(values.map((v, i) => [v, { ...(docs[i].data() as Claim | undefined) }]));
  for (const [i, value] of incoming.entries()) {
    const state = states.get(value)!;
    if ((state.emailUid && state.emailUid !== uid) || (state.usernameUid && state.usernameUid !== uid) ||
        [...raw[i]].some(other => other !== uid)) throw conflict();
  }
  if (beforeName && beforeName !== afterUsername && states.get(beforeName)?.usernameUid === uid)
    delete states.get(beforeName)!.usernameUid;
  states.get(afterUsername)!.usernameUid = uid;

  if (newEmail && newEmail !== priorEmail) {
    if (priorEmail && states.get(priorEmail)?.emailUid === uid) {
      delete states.get(priorEmail)!.emailUid;
      delete states.get(priorEmail)!.verified;
    }
    Object.assign(states.get(newEmail)!, { emailUid: uid, verified: verifiedByBoundInvite });
    tx.set(binding(db, uid), { email: newEmail, enrollmentId: randomUUID() });
  } else if (newEmail && verifiedByBoundInvite) {
    Object.assign(states.get(newEmail)!, { emailUid: uid, verified: true });
  }
  for (const [value, state] of states) {
    if (state.emailUid || state.usernameUid) tx.set(claim(db, value), state);
    else tx.delete(claim(db, value));
  }
}

/**
 * Server-only adapter hook: call only after an independent ownership proof, with
 * the exact UID and email from that proof. Deliberately not exposed as a route.
 */
export async function confirmLoginEmail(db: Firestore, uid: string, provedEmail: string, enrollmentId: string) {
  const email = normalizeLoginEmail(provedEmail);
  if (!loginEmailEnabled() || !email || !enrollmentId) throw new AppError('Cannot verify login email', 400);
  await db.runTransaction(async tx => {
    const [current, snap, user, names] = await Promise.all([
      tx.get(binding(db, uid)), tx.get(claim(db, email)),
      tx.get(db.collection('users').doc(uid)), matchingUsernameIds(db, email, tx),
    ]);
    const data = snap.data() as Claim | undefined;
    if (!user.exists || user.get('isDeleted') === true || current.get('email') !== email ||
        current.get('enrollmentId') !== enrollmentId || data?.emailUid !== uid ||
        (data.usernameUid && data.usernameUid !== uid) || [...names].some(other => other !== uid))
      throw conflict();
    tx.update(snap.ref, { verified: true });
  });
}

export async function findVerifiedLoginEmailUid(db: Firestore, email: string): Promise<string | null> {
  const snap = await claim(db, email).get();
  const data = snap.data() as Claim | undefined;
  if (data?.verified !== true || !data.emailUid) return null;
  const current = await binding(db, data.emailUid).get();
  return current.get('email') === email ? data.emailUid : null;
}
