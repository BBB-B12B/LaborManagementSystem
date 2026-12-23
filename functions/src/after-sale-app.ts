// ============================================================================
//  after-sale-app — shared After Sale (cross-project) Firestore handle
// ============================================================================
//  Every Labor function that writes OUT to the After Sale project goes through
//  this module: projectSync, projectReconcile, dailyContractorSync,
//  dailyContractorReconcile.
//
//  WHY THIS EXISTS (regression history — do not undo):
//    Each of those functions used to do, inline:
//        require(path.resolve(__dirname, '../after-sale-key.json'))
//    after-sale-key.json is gitignored, so it only ever existed on a developer
//    machine. While the gen-1 functions were deployed by hand that was fine —
//    the file travelled with the bundle. Commit b634d7c (2026-10-27) moved them
//    into CI, which builds from a clean checkout with no such file, so from the
//    next push every invocation threw MODULE_NOT_FOUND before writing anything
//    and the whole Labor -> After Sale sync went silently dead.
//
//  CREDENTIAL ORDER (same contract as backend/src/config/firebaseProjectB.ts):
//    1. env AFTER_SALE_KEY_BASE64 — base64 of the service-account JSON.
//    2. functions/after-sale-key.json — local dev / manual deploy.
//    3. THROW, loudly and by name.
//  Never fall back to applicationDefault(): that silently points the handle at
//  the LABOR database, so writes "succeed" into the wrong project and the bug
//  becomes invisible again.
// ============================================================================

import * as admin from 'firebase-admin';
import * as fs from 'fs';
import * as path from 'path';

const AFTER_SALE_APP_NAME = 'afterSaleApp';

/** Resolve the After Sale service-account credential, or throw. */
function loadAfterSaleServiceAccount(): admin.ServiceAccount {
  const b64 = process.env.AFTER_SALE_KEY_BASE64;
  if (b64 && b64.trim()) {
    try {
      return JSON.parse(
        Buffer.from(b64.trim(), 'base64').toString('utf8')
      ) as admin.ServiceAccount;
    } catch (error) {
      throw new Error(
        '[after-sale-app] AFTER_SALE_KEY_BASE64 is set but could not be ' +
          'base64-decoded / JSON-parsed: ' +
          (error instanceof Error ? error.message : String(error))
      );
    }
  }

  // __dirname is functions/lib at runtime, so '..' is the functions root.
  const keyPath = path.resolve(__dirname, '../after-sale-key.json');
  if (fs.existsSync(keyPath)) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(keyPath) as admin.ServiceAccount;
  }

  throw new Error(
    '[after-sale-app] No After Sale credentials found. Set AFTER_SALE_KEY_BASE64 ' +
      '(base64 of the service-account JSON) in the function environment, or place ' +
      'after-sale-key.json in the functions/ root for local use. Refusing to fall ' +
      'back to the default (Labor) project — that would write to the wrong Firestore.'
  );
}

/** Lazily initialise and return the After Sale Firestore handle. */
export const getAfterSaleDb = (): admin.firestore.Firestore => {
  const existing = admin.apps.find((a) => a && a.name === AFTER_SALE_APP_NAME);
  if (existing) return existing.firestore();

  const app = admin.initializeApp(
    { credential: admin.credential.cert(loadAfterSaleServiceAccount()) },
    AFTER_SALE_APP_NAME
  );
  return app.firestore();
};
