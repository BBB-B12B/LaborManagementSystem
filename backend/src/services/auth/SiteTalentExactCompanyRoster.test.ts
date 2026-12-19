import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  scope: vi.fn(), rows: vi.fn(), catalog: vi.fn(), where: vi.fn(),
  select: vi.fn(), limit: vi.fn(), get: vi.fn(),
}));
vi.mock('./SiteTalentIdentity', () => ({readSiteTalentScope:mocks.scope}));
vi.mock('../projectService', () => ({
  readSiteTalentMasterCatalog:mocks.catalog,
  readSiteTalentProjectRows:mocks.rows,
  siteTalentProjectsEnabled:() => false,
  validSiteTalentProjectId:(id:unknown) => typeof id === 'string' && /^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/.test(id),
}));
vi.mock('../../config/collections', () => ({collections:{dailyContractors:{where:mocks.where}}}));
vi.mock('./SiteTalentCompanyPhotos', () => ({companyPortraitSummaries:vi.fn(),companyWorkerKey:()=>'1:0'}));
import { readSiteTalentCompanyRoster } from './SiteTalentCompanyRoster';

const active = (id:string) => ({id,status:'กำลังดำเนินการอยู่'});
const actor = (roleId:string, uid:string, projectLocationIds:string[]=[]) => ({roleId,uid,projectLocationIds});
const read = (projectId:unknown) => readSiteTalentCompanyRoster('synthetic-auth', {projectId});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('LMS_SITETALENT_PARALLEL_PROJECT_READ_ENABLED','true');
  vi.stubEnv('LMS_SITETALENT_MASTER_CATALOG_ENABLED','true');
  vi.stubEnv('LMS_SITETALENT_EXACT_COMPANY_ROSTER_ENABLED','true');
  vi.stubEnv('LMS_SITETALENT_GOD_UIDS','designated-god');
  vi.stubEnv('LMS_SITETALENT_PROJECT_STATUS_WORKLOAD_SUBJECT','');
  mocks.rows.mockResolvedValue([active('P018')]);
  mocks.catalog.mockResolvedValue([active('P003'),active('P018')]);
  mocks.where.mockReturnValue({select:mocks.select});
  mocks.select.mockReturnValue({limit:mocks.limit});
  mocks.limit.mockReturnValue({get:mocks.get});
  mocks.get.mockResolvedValue({docs:[{id:'DC001',data:()=>({
    projectLocationId:'P018',employeeId:'A001',name:'Synthetic worker',
  })}]});
});
afterEach(() => vi.unstubAllEnvs());

describe('exact project company roster', () => {
  it.each([
    actor('MD','designated-md'),actor('GOD','designated-god'),actor('AM','am',['P003','P018']),actor('FM','fm',['P018']),
  ])('reads just the requested project for $roleId and returns the existing payload', async (scope) => {
    mocks.scope.mockResolvedValue(scope);
    await expect(read('P018')).resolves.toEqual({workers:[{
      id:'DC001',projectId:'P018',code:'A001',name:'Synthetic worker',position:'',active:true,
    }]});
    expect(mocks.scope).toHaveBeenCalledTimes(1);
    expect(mocks.scope).toHaveBeenCalledWith('synthetic-auth');
    expect(mocks.rows).toHaveBeenCalledTimes(1);
    expect(mocks.rows).toHaveBeenCalledWith(['P018']);
    expect(mocks.catalog).not.toHaveBeenCalled();
    expect(mocks.where).toHaveBeenCalledTimes(1);
    expect(mocks.where).toHaveBeenCalledWith('projectLocationId','in',['P018']);
  });
  it.each([actor('GOD','other-god'),{...actor('FM','fm',['P003']),siteTalentDepartment:'PD01'}])(
    'rejects $roleId without roster scope before either project or roster read', async (scope) => {
      mocks.scope.mockResolvedValue(scope);
      await expect(read('P018')).rejects.toMatchObject({statusCode:403});
      expect(mocks.rows).not.toHaveBeenCalled();
      expect(mocks.catalog).not.toHaveBeenCalled();
      expect(mocks.where).not.toHaveBeenCalled();
    },
  );
  it.each([[undefined],[{id:'P018',status:'ปิดโครงการ'}],[active('P003')]])(
    'rejects missing, closed or mismatched project metadata', async (row) => {
      mocks.scope.mockResolvedValue(actor('MD','designated-md'));
      mocks.rows.mockResolvedValue(row ? [row] : []);
      await expect(read('P018')).rejects.toMatchObject({statusCode:403});
      expect(mocks.where).not.toHaveBeenCalled();
    },
  );
  it('does not read the project after the identity check fails', async () => {
    mocks.scope.mockRejectedValue({statusCode:401});
    await expect(read('P018')).rejects.toMatchObject({statusCode:401});
    expect(mocks.rows).not.toHaveBeenCalled();
  });
  it('honors both feature controls without reading the roster', async () => {
    vi.stubEnv('LMS_SITETALENT_MASTER_CATALOG_ENABLED','false');
    await expect(read('P018')).rejects.toMatchObject({statusCode:404});
    vi.stubEnv('LMS_SITETALENT_MASTER_CATALOG_ENABLED','true');
    vi.stubEnv('LMS_SITETALENT_PARALLEL_PROJECT_READ_ENABLED','false');
    await expect(read('P018')).rejects.toMatchObject({statusCode:404});
    expect(mocks.scope).not.toHaveBeenCalled();
    expect(mocks.where).not.toHaveBeenCalled();
  });
  it.each([[null,'true'],['P018','false']])('keeps the catalog path for scope %s with the exact flag %s', async (projectId,flag) => {
    vi.stubEnv('LMS_SITETALENT_EXACT_COMPANY_ROSTER_ENABLED',flag);
    mocks.scope.mockResolvedValue(actor('MD','designated-md'));
    await expect(read(projectId)).resolves.toHaveProperty('workers');
    expect(mocks.catalog).toHaveBeenCalledTimes(1);
    expect(mocks.rows).not.toHaveBeenCalled();
  });
});
