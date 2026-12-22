import type { RosterInput } from "../auth/SiteTalentRosterChanges";
// Unregistered integration core. Call only from an authenticated backend boundary.
// All transaction operations MUST address the same LMS Firestore database.
export const COMPANY_RECORDS = "dailyContractors";
const LOCATIONS = "Project";
export const TRANSFER_ORDERS = "siteTalentCompanyTransfers";
export const TRANSFER_LOCKS = "siteTalentCompanyTransferLocks";

export interface TransferActor { id: string; allowedLmsSites: readonly string[] }
export interface TransferOrder {
  members: { docId: string; employeeId: string }[];
  source: string; destination: string; status: "PENDING" | "ACCEPTED" | "REJECTED" | "CANCELLED";
  reason: string; requestedBy: string; requestedAt: Date; decidedBy?: string; decidedAt?: Date;
}
interface Employee { employeeId: string; projectLocationId: string; isActive?: boolean; isDeleted?: boolean; name?: string; skillId?: string }
interface Site { isActive?: boolean; status: string; department: string }
interface Lock { orderId: string }
export interface SharedTransaction {
  get<T>(collection: string, id: string): Promise<T | undefined>;
  put(collection: string, id: string, value: object): void;
  patch(collection: string, id: string, value: object): void;
  remove(collection: string, id: string): void;
  assertStillAuthorized(actor:TransferActor,site:string): Promise<void>;
  assertNoPendingCompanyReview(id:string, source:string): Promise<void>;
  stageRosterChanges(changes:readonly {before:RosterInput;after:RosterInput}[]): Promise<void>;
}
export type SharedRun = <T>(fn: (tx: SharedTransaction) => Promise<T>) => Promise<T>;
export class TransferConflict extends Error {
  constructor(readonly code: "BAD_INPUT" | "FORBIDDEN" | "CONFLICT" | "NOT_FOUND") { super(code); }
}
function key(value: string) {
  if (typeof value !== "string" || !/^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/.test(value)) throw new TransferConflict("BAD_INPUT");
}
function authorize(actor: TransferActor, site: string) {
  if (!actor.id || !actor.allowedLmsSites.includes(site)) throw new TransferConflict("FORBIDDEN");
}
async function activeSite(tx: SharedTransaction, site: string) {
  const found = await tx.get<Site>(LOCATIONS, site);
  if (!found || found.isActive === false || found.status !== "กำลังดำเนินการอยู่" || typeof found.department !== "string" ||
      !found.department.trim()) throw new TransferConflict("CONFLICT");
  return found;
}
export async function requestTransfer(run: SharedRun, actor: TransferActor,
  req: { orderId: string; source: string; destination: string; reason: string; members: TransferOrder["members"] }) {
  const { orderId, source, destination, members } = req;
  const reason=typeof req.reason==="string"?req.reason.trim():"";
  key(orderId); key(source); key(destination);
  if (!reason || reason.length>400 || source === destination || members.length < 1 || members.length > 30 ||
      new Set(members.map(w => w.docId)).size !== members.length ||
      new Set(members.map(w => w.employeeId)).size !== members.length) throw new TransferConflict("BAD_INPUT");
  members.forEach(w => { key(w.docId); if (typeof w.employeeId !== "string" || !w.employeeId.trim() ||
    w.employeeId.length > 128) throw new TransferConflict("BAD_INPUT"); });
  authorize(actor, source);
  return run(async tx => {
    await tx.assertStillAuthorized(actor, source);
    const prior=await tx.get<TransferOrder>(TRANSFER_ORDERS,orderId);
    if(prior){
      if(prior.requestedBy!==actor.id||prior.source!==source||prior.destination!==destination||
        prior.reason!==reason||JSON.stringify(prior.members.map(w=>[w.docId,w.employeeId]).sort())!==JSON.stringify(members.map(w=>[w.docId,w.employeeId]).sort()))
        throw new TransferConflict("CONFLICT");
      return {status:prior.status};
    }
    await Promise.all([activeSite(tx,source),activeSite(tx,destination)]);
    await Promise.all(members.map(async w => {
      const [employee,lock] = await Promise.all([
        tx.get<Employee>(COMPANY_RECORDS,w.docId),tx.get<Lock>(TRANSFER_LOCKS,w.docId),
      ]);
      if (!employee || (employee.isActive === false || employee.isDeleted === true) || employee.employeeId !== w.employeeId ||
          employee.projectLocationId !== source || lock) throw new TransferConflict("CONFLICT");
      await tx.assertNoPendingCompanyReview(w.docId,source);
    }));
    const order: TransferOrder = { members,source,destination,reason,status:"PENDING",requestedBy:actor.id,requestedAt:new Date() };
    tx.put(TRANSFER_ORDERS,orderId,order);
    members.forEach(w=>tx.put(TRANSFER_LOCKS,w.docId,{orderId}));
    return { status:order.status };
  });
}
export async function decideTransfer(run: SharedRun, actor: TransferActor, orderId: string, decision: "ACCEPT" | "REJECT" | "CANCEL", pilot?:ReadonlySet<string>) {
  key(orderId);
  if (decision !== "ACCEPT" && decision !== "REJECT" && decision !== "CANCEL") throw new TransferConflict("BAD_INPUT");
  return run(async tx => {
    const order = await tx.get<TransferOrder>(TRANSFER_ORDERS,orderId);
    if (!order) throw new TransferConflict("NOT_FOUND");
    const siteId=decision==="CANCEL"?order.source:order.destination;
    const outcome=decision==="ACCEPT"?"ACCEPTED":decision==="CANCEL"?"CANCELLED":"REJECTED";
    authorize(actor,siteId);
    await tx.assertStillAuthorized(actor,siteId);
    if(order.status!=="PENDING"){
      if(order.status===outcome)return {status:order.status};
      throw new TransferConflict("CONFLICT");
    }
    if(decision==="ACCEPT"){
      if(pilot&&!pilot.has(order.source)&&!pilot.has(order.destination))throw new TransferConflict("FORBIDDEN");
      await activeSite(tx,order.source);
    }
    const site = decision === "ACCEPT" ? await activeSite(tx,order.destination) : null;
    const people=await Promise.all(order.members.map(async w => {
      if ((await tx.get<Lock>(TRANSFER_LOCKS,w.docId))?.orderId !== orderId) throw new TransferConflict("CONFLICT");
      if (!site) return;
      const employee = await tx.get<Employee>(COMPANY_RECORDS,w.docId);
      if (!employee || (employee.isActive === false || employee.isDeleted === true) || employee.employeeId !== w.employeeId ||
          employee.projectLocationId !== order.source) throw new TransferConflict("CONFLICT");
      await tx.assertNoPendingCompanyReview(w.docId,order.source);
      return {...employee,id:w.docId};
    }));
    if(site)await tx.stageRosterChanges(people.flatMap(before=>before?[{before,after:{...before,projectLocationId:order.destination}}]:[]));
    const when = new Date(), status = outcome;
    order.members.forEach(w => {
      if (site) tx.patch(COMPANY_RECORDS,w.docId,{
        projectLocationId:order.destination,department:site.department,updatedAt:when,updatedBy:actor.id,
      });
      tx.remove(TRANSFER_LOCKS,w.docId);
    });
    tx.patch(TRANSFER_ORDERS,orderId,{status,decidedAt:when,decidedBy:actor.id});
    return {status};
  });
}
