import type { Firestore } from "firebase-admin/firestore";
import type { SharedRun } from "./companyTransfer";

/**
 * Pass the existing LMS backend Firestore client explicitly. No service-account
 * keys, second database, or initialization lives in this adapter.
 */
export function companyTransferFirestore(db: Firestore): SharedRun {
  return fn => db.runTransaction(tx => fn({
    get: async <T>(collection: string, id: string) => {
      const snapshot = await tx.get(db.collection(collection).doc(id));
      return snapshot.data() as T | undefined;
    },
    put: (collection, id, value) => { tx.set(db.collection(collection).doc(id), { ...value }); },
    patch: (collection, id, value) => { tx.update(db.collection(collection).doc(id), { ...value }); },
    remove: (collection, id) => { tx.delete(db.collection(collection).doc(id)); },
  }));
}
