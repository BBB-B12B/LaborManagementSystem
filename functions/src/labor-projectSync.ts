// ============================================================================
//  projectSync — DEPLOY THIS IN THE **LABOR** PROJECT (not After Sale)
// ============================================================================
//  ONE-WAY sync: Labor `Project` -> After Sale `projects`.
//
//  WHY it lives in the Labor project:
//    A Firestore trigger can only watch the database of the project it is
//    deployed in. Projects are created/edited in Labor, so the trigger must
//    run in Labor and write OUT to After Sale.
//
//  CREDENTIALS: handled by ./after-sale-app — env AFTER_SALE_KEY_BASE64 first,
//  then a local functions/after-sale-key.json, else a loud throw. Do NOT inline
//  a require() of the key file here again: it is gitignored, so a CI build has
//  no such file and the function dies before writing (outage of 2026-10-27).
//  CI materialises the key from the AFTER_SALE_KEY_BASE64 secret before deploy
//  (.github/workflows/firebase-deploy.yml).
//
//  BACKSTOP: this trigger only fires on write. ./labor-projectReconcile re-derives
//  the full desired state daily, so a missed window self-heals instead of going
//  silently stale.
//
//  KEY RULE: imageUrl is OWNED by After Sale. This payload MUST NOT include
//  imageUrl, and we use { merge: true } so the existing After Sale photo is
//  preserved on every sync.
//
//  Region note: Labor DB = Singapore (asia-southeast1). The trigger runs there.
//  The cross-region WRITE to the After Sale DB is handled by the After Sale
//  admin SDK client below and is safe.
// ============================================================================

import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import { getAfterSaleDb } from './after-sale-app';

// Default app = Labor project (this function's own project).
if (!admin.apps.length) {
  admin.initializeApp();
}

export const projectSync = functions
  .region('asia-southeast1') // Labor DB region
  .firestore.document('Project/{projectId}')
  .onWrite(async (change, context) => {
    const projectId = context.params.projectId;
    const after = change.after.exists ? change.after.data() : null;

    const afterSaleDb = getAfterSaleDb();

    // --- DELETE propagate: Labor delete -> After Sale delete --------------
    if (!after) {
      try {
        await afterSaleDb.collection('projects').doc(projectId).delete();
        console.log(`[projectSync] ✅ Deleted project ${projectId} in After Sale.`);
      } catch (err) {
        console.error(`[projectSync] ❌ Delete failed for ${projectId}:`, err);
      }
      return;
    }

    // --- CREATE / UPDATE: Labor -> After Sale -----------------------------
    // NOTE: imageUrl intentionally omitted — After Sale owns it. merge:true
    // preserves the existing After Sale photo.
    const payload: admin.firestore.DocumentData = {
      id: projectId,
      code: after.code || projectId,
      projectCode: after.projectCode || '',
      name: after.projectName || after.name || '',
      affiliation: after.department || '',
      status: after.status || 'กำลังดำเนินการอยู่',
      // Mirror the Labor doc's createdAt. After Sale lists order by this
      // field, so a doc written without it is silently invisible there.
      // Mirroring (not serverTimestamp) keeps repeat syncs idempotent.
      createdAt: after.createdAt ?? admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    try {
      await afterSaleDb.collection('projects').doc(projectId).set(payload, { merge: true });
      console.log(`[projectSync] ✅ Synced project ${projectId} (${payload.name}) Labor -> After Sale.`);
    } catch (err) {
      console.error(`[projectSync] ❌ Sync failed for ${projectId}:`, err);
    }
  });
