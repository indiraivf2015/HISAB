const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today's date as YYYY-MM-DD in the server's local timezone. */
export function todayISO(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidISODate(v: string): boolean {
  const m = ISO.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Validation for an expense date: real calendar date, not absurdly old or far in the future. */
export function checkExpenseDate(v: string): string | null {
  if (!v) return 'Pick a date';
  if (!isValidISODate(v)) return 'Use a real date (YYYY-MM-DD)';
  if (v < '2000-01-01') return 'That date is too far in the past';
  const limit = new Date();
  limit.setFullYear(limit.getFullYear() + 1);
  if (v > todayISO(limit)) return 'That date is more than a year away';
  return null;
}

const monthFmt = new Intl.DateTimeFormat('en-IN', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "2026-11-04" → "November 2026" */
export function monthLabel(iso: string): string {
  const [y, m] = iso.split('-').map(Number);
  return monthFmt.format(new Date(Date.UTC(y, m - 1, 1)));
}
