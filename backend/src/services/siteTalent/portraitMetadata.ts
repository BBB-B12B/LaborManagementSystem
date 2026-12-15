// Internal LMS document field. Never accept this from generic user/worker updates.
export const PORTRAIT_CAP = 10;
export const PROPOSAL_IMAGE_CAP = 3;
export type PortraitOwner = { collection: "users" | "dailyContractors"; id: string };
export type PortraitGallery = Readonly<{ version: number; ids: readonly string[]; coverId: string | null }>;
export interface ApprovedAsset {
  id: string;
  owner: PortraitOwner;
  approved: boolean;
}
const opaqueId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
function invalid(): never { throw new Error("Portrait update rejected"); }

/** Use under the authenticated approval transaction, after reading each private asset. */
export function nextGallery(owner: PortraitOwner, current: PortraitGallery | null, expected: number,
  selected: readonly ApprovedAsset[], coverId: string | null): PortraitGallery {
  if ((owner.collection!=="users" && owner.collection!=="dailyContractors") || !opaqueId(owner.id) ||
      !Number.isSafeInteger(expected) || expected<0 || expected>=Number.MAX_SAFE_INTEGER ||
      expected!==(current?.version??0) || selected.length>PORTRAIT_CAP) invalid();
  const ids=selected.map(image=>{
    if(!opaqueId(image.id)||image.approved!==true||image.owner.collection!==owner.collection||
        image.owner.id!==owner.id) invalid();
    return image.id;
  });
  if(new Set(ids).size!==ids.length || (ids.length ? !coverId || !ids.includes(coverId) : coverId!==null)) invalid();
  return Object.freeze({version:expected+1,ids:Object.freeze(ids),coverId});
}
export function hasPortrait(gallery?: PortraitGallery | null): boolean {
  return !!gallery?.coverId && gallery.ids.includes(gallery.coverId);
}
