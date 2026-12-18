import { describe, expect, it, vi } from 'vitest';
vi.mock('../../config/collections', () => ({ collections: {} }));
vi.mock('../projectService', () => ({ validSiteTalentProjectId: (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id) }));
vi.mock('./SiteTalentCompanyPhotos', () => ({}));
vi.mock('./SiteTalentProjects', () => ({ querySiteTalentProjects: vi.fn() }));
import { projectCompanyRoster, selectRosterScope } from './SiteTalentCompanyRoster';

describe('canonical company roster', () => {
  const catalog = [{ id: 'P003', status: 'กำลังดำเนินการอยู่' }, { id: 'P004', status: 'ปิดโครงการ' }];

  it('restricts exact and aggregate scopes to active, authorized projects', () => {
    expect(selectRosterScope(null, catalog)).toEqual(['P003']);
    expect(selectRosterScope('P003', catalog)).toEqual(['P003']);
    expect(() => selectRosterScope('P004', catalog)).toThrow();
    expect(() => selectRosterScope('P999', catalog)).toThrow();
  });

  it('returns only approved fields, and excludes rows assigned elsewhere', () => {
    const row = { id:'dc-one', projectLocationId:'P003', employeeId:'DC001', name:'Synthetic', skillId:'Technician', dailyWageRate:999 };
    expect(projectCompanyRoster([row,{...row,id:'foreign',projectLocationId:'P999'}], ['P003'])).toEqual([
      { id:'dc-one', projectId:'P003', code:'DC001', name:'Synthetic', position:'Technician', active:true },
    ]);
  });
});
