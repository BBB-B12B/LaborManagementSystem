// Unregistered integration core. Call only from an authenticated backend boundary.
// All transaction operations MUST address the same LMS Firestore database.
export const COMPANY_RECORDS = "dailyContractors";
const LOCATIONS = "projectLocations";
export const TRANSFER_ORDERS = "siteTalentCompanyTransfers";
export const TRANSFER_LOCKS = "siteTalentCompanyTransferLocks";

export interface TransferActor { id: string; allowedLmsSites: readonly string[] }
export interface TransferOrder {
  members: { docId: string; employeeId: string }[];
  source: string; destination: string; status: "PENDING" | "ACCEPTED" | "REJECTED";
  requestedBy: string; requestedAt: Date; decidedBy?: string; decidedAt?: Date;
}
interface Employee { employeeId: string; projectLocationId: string; isActive: boolean }
interface Site { isActive: boolean; status: string; department: string }
interface Lock { orderId: string }
export interface SharedTransaction {
  get<T>(collection: string, id: string): Promise<T | undefined>;
  put(collection: string, id: string, value: object): void;
  patch(collection: string, id: string, value: object): void;
  remove(collection: string, id: string): void;
}
export type SharedRun = <T>(fn: (tx: SharedTransaction) => Promise<T>) => Promise<T>;
export class TransferConflict extends Error {
  constructor(readonly code: "BAD_INPUT" | "FORBIDDEN" | "CONFLICT" | "NOT_FOUND") { super(code); }
}
function key(value: string) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new TransferConflict("BAD_INPUT");
}
function authorize(actor: TransferActor, site: string) {
  if (!actor.id || !actor.allowedLmsSites.includes(site)) throw new TransferConflict("FORBIDDEN");
}
async function activeSite(tx: SharedTransaction, site: string) {
  const found = await tx.get<Site>(LOCATIONS, site);
  if (!found || found.isActive !== true || found.status !== "active" || typeof found.department !== "string" ||
      !found.department.trim()) throw new TransferConflict("CONFLICT");
  return found;
}
export async function requestTransfer(run: SharedRun, actor: TransferActor,
  req: { orderId: string; source: string; destination: string; members: TransferOrder["members"] }) {
  const { orderId, source, destination, members } = req;
  key(orderId); key(source); key(destination);
  if (source === destination || members.length < 1 || members.length > 30 ||
      new Set(members.map(w => w.docId)).size !== members.length ||
      new Set(members.map(w => w.employeeId)).size !== members.length) throw new TransferConflict("BAD_INPUT");
  members.forEach(w => { key(w.docId); if (typeof w.employeeId !== "string" || !w.employeeId.trim() ||
    w.employeeId.length > 128) throw new TransferConflict("BAD_INPUT"); });
  authorize(actor, source);
  return run(async tx => {
    await Promise.all([activeSite(tx,source),activeSite(tx,destination)]);
    if (await tx.get<TransferOrder>(TRANSFER_ORDERS,orderId)) throw new TransferConflict("CONFLICT");
    await Promise.all(members.map(async w => {
      const [employee,lock] = await Promise.all([
        tx.get<Employee>(COMPANY_RECORDS,w.docId),tx.get<Lock>(TRANSFER_LOCKS,w.docId),
      ]);
      if (!employee || employee.isActive !== true || employee.employeeId !== w.employeeId ||
          employee.projectLocationId !== source || lock) throw new TransferConflict("CONFLICT");
    }));
    const order: TransferOrder = { members,source,destination,status:"PENDING",requestedBy:actor.id,requestedAt:new Date() };
    tx.put(TRANSFER_ORDERS,orderId,order);
    members.forEach(w=>tx.put(TRANSFER_LOCKS,w.docId,{orderId}));
    return { status:order.status };
  });
}
export async function decideTransfer(run: SharedRun, actor: TransferActor, orderId: string, decision: "ACCEPT" | "REJECT") {
  key(orderId);
  if (decision !== "ACCEPT" && decision !== "REJECT") throw new TransferConflict("BAD_INPUT");
  return run(async tx => {
    const order = await tx.get<TransferOrder>(TRANSFER_ORDERS,orderId);
    if (!order) throw new TransferConflict("NOT_FOUND");
    authorize(actor,order.destination);
    if (order.status !== "PENDING") throw new TransferConflict("CONFLICT");
    const site = decision === "ACCEPT" ? await activeSite(tx,order.destination) : null;
    await Promise.all(order.members.map(async w => {
      if ((await tx.get<Lock>(TRANSFER_LOCKS,w.docId))?.orderId !== orderId) throw new TransferConflict("CONFLICT");
      if (!site) return;
      const employee = await tx.get<Employee>(COMPANY_RECORDS,w.docId);
      if (!employee || employee.isActive !== true || employee.employeeId !== w.employeeId ||
          employee.projectLocationId !== order.source) throw new TransferConflict("CONFLICT");
    }));
    const when = new Date(), status = site ? "ACCEPTED" : "REJECTED";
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
