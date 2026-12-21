import type { Firestore } from "firebase-admin/firestore";
import { COMPANY_RECORDS,TransferConflict,type SharedRun } from "./companyTransfer";
import { rosterJournalProjects,rosterJournalWritesEnabled,stageRosterJournalBatch } from "../auth/SiteTalentRosterJournal";


/**
 * Pass the existing LMS backend Firestore client explicitly. No service-account
 * keys, second database, or initialization lives in this adapter.
 */
export function companyTransferFirestore(db: Firestore, mayManage:(uid:string,site:string,profile:unknown)=>boolean): SharedRun {
  return fn => db.runTransaction(tx => fn({
    get: async <T>(collection: string, id: string) => {
      const snapshot = await tx.get(db.collection(collection).doc(id));
      return snapshot.data() as T | undefined;
    },
    put: (collection, id, value) => { tx.set(db.collection(collection).doc(id), { ...value }); },
    patch: (collection, id, value) => { tx.update(db.collection(collection).doc(id), { ...value }); },
    remove: (collection, id) => { tx.delete(db.collection(collection).doc(id)); },
    assertStillAuthorized:async(actor,site)=>{
      const profile=(await tx.get(db.collection("users").doc(actor.id))).data();
      if(!mayManage(actor.id,site,profile))throw new TransferConflict("FORBIDDEN");
    },
    assertNoPendingCompanyPhoto:async(id,source)=>{
      const [worker,card]=await tx.getAll(db.collection(COMPANY_RECORDS).doc(id),
        db.collection("lmsPrivateSiteTalentCompanyPhotos").doc(id));
      const time=worker.createTime,version=worker.updateTime;
      if (time&&version&&card.get("workerKey")===`${time.seconds}:${time.nanoseconds}`&&
          card.get("pendingProjectId")===source&&card.get("pendingWorkerRevision")===`${version.seconds}:${version.nanoseconds}`)
        throw new TransferConflict("CONFLICT");
    },
    stageRosterChanges:async changes=>{
      if(rosterJournalWritesEnabled())await stageRosterJournalBatch(db,tx,changes,rosterJournalProjects());
    },
  }));
}
