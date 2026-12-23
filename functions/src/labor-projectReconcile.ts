// ============================================================================
//  projectReconcile — DEPLOY THIS IN THE **LABOR** PROJECT (not After Sale)
// ============================================================================
//  Daily safety net for `projectSync`. That trigger fires once, on write, so a
//  project created/edited during any window where the cross-project write fails
//  (cold start, transient error, quota — or, as happened from 2026-10-27, a
//  missing service-account key in the CI bundle) stays permanently out of sync
//  with nothing to notice or retry it. projectSync had no backstop, which is
//  why that outage ran silently for about two months.
//
//  This scheduled function re-derives the full desired state every run:
//    1. Read every Labor `Project` doc.
//    2. Diff each against its After Sale copy (same doc id).
//    3. Missing           -> create it.
//       Present but stale -> update the drifted fields.
//    4. Orphans (in After Sale, absent from Labor) are LOGGED, never deleted —
//       After Sale may legitimately hold projects this system did not create.
//       (This is the one deliberate difference from dailyContractorReconcile.)
//
//  Same fields and the same { merge: true } semantics as the onWrite trigger,
//  so running this changes nothing for a project that is already in sync.
//  KEY RULE: imageUrl is OWNED by After Sale — never written here.
//
//  CREDENTIALS: ./after-sale-app (env AFTER_SALE_KEY_BASE64 -> local file -> throw).
// ============================================================================

import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import { getAfterSaleDb } from './after-sale-app';

if (!admin.apps.length) {
  admin.initializeApp();
}

const PROJECT_COLLECTION_LABOR = 'Project';
const PROJECT_COLLECTION_AFTER_SALE = 'projects';
const SYNCED_FIELDS = ['code', 'projectCode', 'name', 'affiliation', 'status'] as const;

/** Desired After Sale shape for a Labor project. Mirrors projectSync's payload. */
function buildPayload(projectId: string, data: admin.firestore.DocumentData) {
  return {
    id: projectId,
    code: data.code || projectId,
    projectCode: data.projectCode || '',
    name: data.projectName || data.name || '',
    affiliation: data.department || '',
    status: data.status || 'กำลังดำเนินการอยู่',
  };
}

function isDrifted(
  desired: ReturnType<typeof buildPayload>,
  existing: admin.firestore.DocumentData
): boolean {
  // A doc with no createdAt is invisible to any After Sale list that orders by
  // it, so treat that as drift too — this is what backfills the docs written
  // before projectSync started mirroring createdAt.
  if (!existing.createdAt) return true;
  return SYNCED_FIELDS.some((f) => existing[f] !== desired[f]);
}

export const projectReconcile = functions
  .region('asia-southeast1') // Labor DB region
  .pubsub.schedule('every 24 hours')
  .onRun(async () => {
    const afterSaleDb = getAfterSaleDb();
    const labor = admin.firestore();

    const [laborSnap, afterSaleSnap] = await Promise.all([
      labor.collection(PROJECT_COLLECTION_LABOR).get(),
      afterSaleDb.collection(PROJECT_COLLECTION_AFTER_SALE).get(),
    ]);

    const laborIds = new Set<string>();
    let created = 0;
    let updated = 0;
    let failed = 0;

    for (const doc of laborSnap.docs) {
      const data = doc.data();
      laborIds.add(doc.id);

      const desired = buildPayload(doc.id, data);
      const targetRef = afterSaleDb.collection(PROJECT_COLLECTION_AFTER_SALE).doc(doc.id);
      const createdAt = data.createdAt ?? admin.firestore.FieldValue.serverTimestamp();

      try {
        const existingDoc = afterSaleSnap.docs.find((d) => d.id === doc.id);
        if (!existingDoc || !existingDoc.exists) {
          await targetRef.set(
            { ...desired, createdAt, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
            { merge: true }
          );
          created++;
          console.log(`[projectReconcile] ✅ Created missing project ${doc.id} (${desired.name}) in After Sale.`);
        } else if (isDrifted(desired, existingDoc.data())) {
          await targetRef.set(
            { ...desired, createdAt, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
            { merge: true }
          );
          updated++;
          console.log(`[projectReconcile] ✅ Healed drifted project ${doc.id} (${desired.name}) in After Sale.`);
        }
      } catch (err) {
        failed++;
        console.error(`[projectReconcile] ❌ Failed to heal ${doc.id}:`, err);
      }
    }

    // Orphans are reported, not removed — deletion stays with the projectSync
    // trigger, which knows an actual Labor delete happened.
    const orphans = afterSaleSnap.docs.filter((d) => !laborIds.has(d.id)).map((d) => d.id);
    if (orphans.length) {
      console.warn(
        `[projectReconcile] ⚠️ ${orphans.length} After Sale project(s) have no Labor counterpart: ${orphans.join(', ')}`
      );
    }

    console.log(
      `[projectReconcile] Done. created=${created} updated=${updated} orphans=${orphans.length} failed=${failed}`
    );
    return null;
  });
