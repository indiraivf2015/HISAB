import { readdirSync, readFileSync } from 'fs';
import type hbsModule from 'hbs';
import { basename, extname, join } from 'path';
import { formatMoney, formatPlain } from '../ledger/money';

type Hbs = typeof hbsModule;

const dateFmt = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const shortFmt = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const stampFmt = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

function toDate(v: unknown): Date | null {
  if (v instanceof Date) return v;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T00:00:00Z`);
  if (typeof v === 'string' || typeof v === 'number') return new Date(v);
  return null;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));

export function registerHelpers(hbs: Hbs): void {
  /** {{money 12345}} → ₹123.45 ; {{money x abs=true}} drops the sign */
  hbs.registerHelper('money', (v: unknown, options: { hash?: { abs?: boolean } }) => {
    const n = num(v);
    return formatMoney(options?.hash?.abs ? Math.abs(n) : n);
  });

  /** Plain decimal for form values: 125050 → "1250.50" */
  hbs.registerHelper('plain', (v: unknown) =>
    v === null || v === undefined || v === '' ? '' : formatPlain(num(v)),
  );

  /** {{date d}} → 4 Nov 2026, {{date d "short"}} → 4 Nov, {{date ts "time"}} → 4 Nov 2026, 3:05 pm */
  hbs.registerHelper('date', (v: unknown, style: unknown) => {
    const d = toDate(v);
    if (!d || Number.isNaN(d.getTime())) return '';
    if (style === 'short') return shortFmt.format(d);
    if (style === 'time') return stampFmt.format(d);
    return dateFmt.format(d);
  });

  hbs.registerHelper('eq', (a: unknown, b: unknown) => a === b);

  /** Safe JSON for embedding in a <script type="application/json"> block. */
  hbs.registerHelper(
    'json',
    (v: unknown) =>
      new hbs.handlebars.SafeString(
        JSON.stringify(v ?? null)
          .replace(/</g, '\\u003c')
          .replace(/>/g, '\\u003e')
          .replace(/&/g, '\\u0026'),
      ),
  );

  /** {{pluralize 3 "person" "people"}} → "3 people" */
  hbs.registerHelper('pluralize', (n: unknown, singular: unknown, plural: unknown) => {
    const count = num(n);
    const one = String(singular);
    const many = typeof plural === 'string' ? plural : `${one}s`;
    return `${count} ${count === 1 ? one : many}`;
  });

  /** Colour class for a balance from the viewer's side. */
  hbs.registerHelper('balanceClass', (v: unknown) => {
    const n = num(v);
    return n > 0 ? 'pos' : n < 0 ? 'neg' : 'zero';
  });

  /** {{avatar name}} / {{avatar name "lg"}} → a round badge with initials, colour picked from the name. */
  hbs.registerHelper('avatar', (name: unknown, size: unknown) => {
    const n = typeof name === 'string' ? name : '';
    const cls = `av av-${avatarHue(n)}${typeof size === 'string' ? ` av-${size}` : ''}`;
    return new hbs.handlebars.SafeString(
      `<span class="${cls}" aria-hidden="true">${hbs.handlebars.escapeExpression(initials(n))}</span>`,
    );
  });

  /** {{initial name}} → first letter, for group tiles. */
  hbs.registerHelper('initial', (name: unknown) =>
    typeof name === 'string' ? (name.trim()[0] ?? '?').toUpperCase() : '?',
  );

  /** {{hue name}} → 0..7, a stable colour bucket for a string. */
  hbs.registerHelper('hue', (name: unknown) => avatarHue(typeof name === 'string' ? name : ''));
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? '') : '';
  return (first + last).toUpperCase();
}

export function avatarHue(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h % 8;
}

/** Registers every file in views/partials synchronously, so the first render never races. */
export function registerPartials(hbs: Hbs, dir: string): void {
  for (const file of readdirSync(dir)) {
    if (extname(file) !== '.hbs') continue;
    hbs.registerPartial(basename(file, '.hbs'), readFileSync(join(dir, file), 'utf8'));
  }
}
