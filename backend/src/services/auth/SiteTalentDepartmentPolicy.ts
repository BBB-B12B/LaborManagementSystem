/** Canonical department codes are sourced from LMS, never the client. */
export const departmentCode = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toUpperCase();
  const code = value.replace(/^PD-0?([1-5])$/, 'PD0$1');
  return /^(PD0[1-5]|HO|WH)$/.test(code) ? code : null;
};

export function siteTalentHomeProject(raw: unknown, assigned: readonly string[]): string | null {
  const unique = [...new Set(assigned)];
  if (typeof raw === 'string' && unique.includes(raw)) return raw;
  return unique.length === 1 ? unique[0] : null;
}

export function departmentReadOnlyRows<T extends {department: string; status: string}>(
  department: string | null, rows: readonly T[]
): T[] {
  return department ? rows.filter(row =>
    row.status === 'กำลังดำเนินการอยู่' && departmentCode(row.department) === department
  ) : [];
}
