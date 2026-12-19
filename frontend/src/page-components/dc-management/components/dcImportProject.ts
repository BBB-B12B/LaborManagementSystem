export interface ProjectOption {
  id: string;
  name: string;
  code: string;
  department: string;
}

const key = (value: string) => value.trim().toLowerCase();
const header = (value: string) => key(value.replace(/[\uFEFF\s]/g, ''));
const canonical = 'รหัสโครงการ';
const legacyCode = 'รหัสโครงการ(คั่นด้วยคอมมา)';
const department = 'หน่วยงาน';
const siteHeaders = [canonical, legacyCode, department];

export function importColumn(headers: string[], ...names: string[]) {
  const aliases = names.map(header);
  return headers.findIndex((name) => aliases.includes(header(name)));
}

export function importProjectRaw(headers: string[], row: string[]) {
  return siteHeaders.map(name => row[importColumn(headers, name)]?.trim())
    .find(Boolean) ?? '';
}

export function findImportProject(input: string, projects: ProjectOption[]) {
  const exact = key(input);
  if (!exact) return null;
  const fields = ['id', 'code', 'name', 'department'] as const;
  const matches = fields.map(field => projects.filter(p => key(p[field]) === exact)).find(group => group.length) ?? [];
  return matches.length === 1 ? matches[0] : null;
}

export function prepareImportProjectRows(headers: string[], rows: string[][], selected: Record<number,string>) {
  const nextHeaders = [...headers];
  const nextRows = rows.map(row => [...row]);
  if (!Object.keys(selected).length) return { headers: nextHeaders, rows: nextRows };
  let index = importColumn(nextHeaders, canonical);
  if (index < 0) {
    index = nextHeaders.length;
    nextHeaders.push(canonical);
  }
  for (const [rowNumber, id] of Object.entries(selected)) {
    const row = nextRows[Number(rowNumber)];
    if (!row) continue;
    for (const [col, name] of nextHeaders.entries()) {
      if (siteHeaders.includes(header(name))) row[col] = '';
    }
    row[index] = id.trim();
  }
  return { headers: nextHeaders, rows: nextRows.map(row => Array.from({length: nextHeaders.length}, (_, col) => row[col] ?? '')) };
}
