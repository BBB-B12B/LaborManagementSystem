import { describe, expect, it } from 'vitest';
import { findImportProject, importProjectRaw, prepareImportProjectRows } from './dcImportProject';

const projects = [
  { id: 'P001', name: 'Site A', code: 'SA', department: 'Same department' },
  { id: 'P002', name: 'Site B', code: 'SB', department: 'Same department' },
];

describe('DC import preview project selection', () => {
  it('uses exact identities without guessing a project from a shared department', () => {
    expect(findImportProject('Same department', projects)).toBeNull();
    expect(findImportProject(' p002 ', projects)).toEqual(projects[1]);
  });

  it('submits the chosen ID without modifying unedited rows or reordered non-project columns', () => {
    const headers = ['ตำแหน่ง','หน่วยงาน','รหัสพนักงาน','EmployeeName'];
    const rows = [['skilled','Same department','X1','One'],['other','','X2','Two']];
    expect(importProjectRaw(headers, rows[0])).toBe('Same department');
    expect(prepareImportProjectRows(headers,rows,{0:'P002'})).toEqual({
      headers:[...headers,'รหัสโครงการ'],
      rows:[['skilled','','X1','One','P002'],['other','','X2','Two','']],
    });
    expect(rows[0][1]).toBe('Same department');
  });

  it('preserves an omitted project column when the operator has not made a choice', () => {
    const headers = ['รหัสพนักงาน','EmployeeName'];
    const rows = [['X1','One']];
    expect(prepareImportProjectRows(headers,rows,{})).toEqual({headers,rows});
  });
});
