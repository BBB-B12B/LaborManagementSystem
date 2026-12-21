// No configured scope means no transfer enablement.
export function companyTransferPilotProjects(env=process.env):ReadonlySet<string>{
  if(env.LMS_SITETALENT_COMPANY_TRANSFERS_ENABLED!=='true')return new Set();
  const ids=(env.LMS_SITETALENT_COMPANY_TRANSFER_PROJECTS??'').split(',').map(x=>x.trim()).filter(Boolean);
  return ids.length<=4&&ids.every(x=>/^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/.test(x))?new Set(ids):new Set();
}
export function touchesCompanyTransferPilot(projects:ReadonlySet<string>,source:unknown,dest:unknown){
  return [source,dest].some(x=>typeof x==='string'&&projects.has(x));
}
