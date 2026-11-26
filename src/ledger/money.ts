/**
 * Money helpers. Everything is integer paise (minor units). Parsing never goes through floats:
 * strings are split on the decimal point and the two halves are combined as integers.
 */

/** ₹100 crore. Anything above this is almost certainly a typo. */
export const MAX_MINOR = 100_000_000_00;
export const MAX_SHARES = 10_000;
export const FULL_PERCENT_BP = 10_000;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const inrParts = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const inrGrouping = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

function clean(input: string): string {
  return input.replace(/[\s,₹]/g, '').replace(/^rs\.?/i, '');
}

/** "1,250.5" → 125050. Rejects negatives, more than two decimals and absurd values. */
export function parseMoney(input: string | undefined | null): Parsed<number> {
  const raw = clean(String(input ?? ''));
  if (raw === '') return { ok: false, error: 'Enter an amount' };
  if (raw.startsWith('-')) return { ok: false, error: "Amount can't be negative" };
  const m = /^(\d*)(?:\.(\d*))?$/.exec(raw);
  if (!m || (m[1] === '' && !m[2]))
    return { ok: false, error: 'Enter a number like 1250 or 1,250.50' };
  const whole = m[1] === '' ? '0' : m[1];
  const frac = m[2] ?? '';
  if (frac.length > 2) return { ok: false, error: 'Use at most 2 decimal places' };
  if (whole.replace(/^0+/, '').length > 10) return { ok: false, error: 'That amount is too large' };
  const value = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (value > MAX_MINOR) return { ok: false, error: 'That amount is too large' };
  return { ok: true, value };
}

/** "33.33" → 3333 basis points. */
export function parsePercent(input: string | undefined | null): Parsed<number> {
  const raw = String(input ?? '').replace(/[\s%]/g, '');
  if (raw === '') return { ok: false, error: 'Enter a percentage' };
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(raw);
  if (!m) return { ok: false, error: 'Use a number like 25 or 33.33' };
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  if (bp > FULL_PERCENT_BP) return { ok: false, error: "Can't be more than 100%" };
  return { ok: true, value: bp };
}

export function parseShares(input: string | undefined | null): Parsed<number> {
  const raw = String(input ?? '').trim();
  if (raw === '') return { ok: false, error: 'Enter a share count' };
  if (!/^\d+$/.test(raw)) return { ok: false, error: 'Shares are whole numbers' };
  const n = Number(raw);
  if (n < 1) return { ok: false, error: 'Shares must be at least 1' };
  if (n > MAX_SHARES) return { ok: false, error: `At most ${MAX_SHARES} shares` };
  return { ok: true, value: n };
}

/** 123456700 → "₹12,34,567.00". Formats the rupee part as an integer, so no float division. */
export function formatMoney(minor: number): string {
  const abs = Math.abs(minor);
  const rupees = Math.trunc(abs / 100);
  const paise = abs - rupees * 100;
  const body = inrParts
    .formatToParts(rupees)
    .map((p) => (p.type === 'fraction' ? String(paise).padStart(2, '0') : p.value))
    .join('');
  return minor < 0 ? `-${body}` : body;
}

/** 125050 → "1250.50". For form values and CSV cells. */
export function formatPlain(minor: number): string {
  const abs = Math.abs(minor);
  const rupees = Math.trunc(abs / 100);
  const paise = abs - rupees * 100;
  return `${minor < 0 ? '-' : ''}${rupees}.${String(paise).padStart(2, '0')}`;
}

/** 1234567 → "12,34,567" (Indian grouping, no symbol). */
export function formatGrouped(n: number): string {
  return inrGrouping.format(n);
}

/** 3333 → "33.33", 5000 → "50". */
export function formatPercent(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const frac = bp - whole * 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}`;
}
