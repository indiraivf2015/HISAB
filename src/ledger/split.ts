import { formatMoney, formatPercent, FULL_PERCENT_BP } from './money';

export type Method = 'equal' | 'exact' | 'percent' | 'shares';

/**
 * One person in a split. `value` depends on the method:
 *  - equal:   ignored
 *  - exact:   owed amount in paise
 *  - percent: basis points (33.33% → 3333)
 *  - shares:  positive integer share count
 */
export interface Participant {
  userId: string;
  value?: number;
}

export interface Owed {
  userId: string;
  owedMinor: number;
}

export interface Payer {
  userId: string;
  paidMinor: number;
}

export interface SplitRow {
  userId: string;
  paidMinor: number;
  owedMinor: number;
}

/** A validation problem the person can fix. `field` says which part of the form it belongs to. */
export class LedgerError extends Error {
  constructor(
    message: string,
    readonly field: 'split' | 'payers' | 'amount' = 'split',
  ) {
    super(message);
    this.name = 'LedgerError';
  }
}

const byUserId = <T extends { userId: string }>(a: T, b: T) =>
  a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;

function assertPositiveTotal(totalMinor: number): void {
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) {
    throw new LedgerError('Amount must be more than ₹0.00', 'amount');
  }
}

function assertUnique(people: { userId: string }[]): void {
  if (new Set(people.map((p) => p.userId)).size !== people.length) {
    throw new LedgerError('The same person appears twice');
  }
}

/**
 * Largest-remainder apportionment in BigInt: each person gets floor(total × w / W), then the
 * leftover paise go one at a time to the largest remainders. Ties go to the lower user id.
 * `people` must already be sorted by user id.
 */
function apportion(totalMinor: number, people: { userId: string; weight: number }[]): Owed[] {
  const total = BigInt(totalMinor);
  const sumW = people.reduce((s, p) => s + BigInt(p.weight), 0n);
  const rows = people.map((p, i) => {
    const scaled = total * BigInt(p.weight);
    return { i, userId: p.userId, base: scaled / sumW, rem: scaled % sumW };
  });
  let leftover = total - rows.reduce((s, r) => s + r.base, 0n);
  const order = [...rows].sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  for (const r of order) {
    if (leftover === 0n) break;
    r.base += 1n;
    leftover -= 1n;
  }
  return rows.map((r) => ({ userId: r.userId, owedMinor: Number(r.base) }));
}

export function computeOwedShares(
  totalMinor: number,
  method: Method,
  participants: Participant[],
): Owed[] {
  assertPositiveTotal(totalMinor);
  assertUnique(participants);
  const people = [...participants].sort(byUserId);
  if (people.length === 0) throw new LedgerError('Pick at least one person to split with');

  switch (method) {
    case 'equal': {
      const n = people.length;
      if (totalMinor < n) {
        throw new LedgerError(
          `${formatMoney(totalMinor)} is too small to split between ${n} people`,
        );
      }
      const each = Math.floor(totalMinor / n);
      const extra = totalMinor - each * n;
      return people.map((p, i) => ({ userId: p.userId, owedMinor: each + (i < extra ? 1 : 0) }));
    }

    case 'exact': {
      const rows = people.map((p) => {
        const v = p.value ?? 0;
        if (!Number.isSafeInteger(v) || v < 0)
          throw new LedgerError('Amounts must be ₹0.00 or more');
        return { userId: p.userId, owedMinor: v };
      });
      const diff = totalMinor - rows.reduce((s, r) => s + r.owedMinor, 0);
      if (diff > 0) throw new LedgerError(`${formatMoney(diff)} left to assign`);
      if (diff < 0) throw new LedgerError(`${formatMoney(-diff)} over`);
      return rows.filter((r) => r.owedMinor > 0);
    }

    case 'percent': {
      for (const p of people) {
        if (!Number.isSafeInteger(p.value) || (p.value ?? 0) <= 0) {
          throw new LedgerError('Everyone included needs a percentage above 0');
        }
      }
      const sum = people.reduce((s, p) => s + (p.value ?? 0), 0);
      if (sum !== FULL_PERCENT_BP) {
        const left = FULL_PERCENT_BP - sum;
        throw new LedgerError(
          left > 0
            ? `Percentages add up to ${formatPercent(sum)}%. ${formatPercent(left)}% left to assign`
            : `Percentages add up to ${formatPercent(sum)}%. That's ${formatPercent(-left)}% over`,
        );
      }
      return apportion(
        totalMinor,
        people.map((p) => ({ userId: p.userId, weight: p.value ?? 0 })),
      );
    }

    case 'shares': {
      for (const p of people) {
        if (!Number.isSafeInteger(p.value) || (p.value ?? 0) < 1) {
          throw new LedgerError('Shares must be whole numbers, at least 1');
        }
      }
      return apportion(
        totalMinor,
        people.map((p) => ({ userId: p.userId, weight: p.value ?? 0 })),
      );
    }
  }
}

/** Multiple payers must add up to exactly the total. A single payer is `[{ userId, paidMinor: total }]`. */
export function computePaidShares(totalMinor: number, payers: Payer[]): Payer[] {
  assertPositiveTotal(totalMinor);
  assertUnique(payers);
  for (const p of payers) {
    if (!Number.isSafeInteger(p.paidMinor) || p.paidMinor < 0) {
      throw new LedgerError('Paid amounts must be ₹0.00 or more', 'payers');
    }
  }
  const rows = payers.filter((p) => p.paidMinor > 0).sort(byUserId);
  if (rows.length === 0) throw new LedgerError('Someone has to have paid', 'payers');
  const diff = totalMinor - rows.reduce((s, p) => s + p.paidMinor, 0);
  if (diff > 0)
    throw new LedgerError(`Payments are ${formatMoney(diff)} short of the total`, 'payers');
  if (diff < 0)
    throw new LedgerError(`Payments are ${formatMoney(-diff)} more than the total`, 'payers');
  return rows;
}

/** Merge payers and owed shares into one row per person. Guarantees Σpaid = Σowed = total. */
export function buildSplitRows(totalMinor: number, paid: Payer[], owed: Owed[]): SplitRow[] {
  const map = new Map<string, SplitRow>();
  const row = (userId: string) => {
    let r = map.get(userId);
    if (!r) {
      r = { userId, paidMinor: 0, owedMinor: 0 };
      map.set(userId, r);
    }
    return r;
  };
  for (const p of paid) row(p.userId).paidMinor += p.paidMinor;
  for (const o of owed) row(o.userId).owedMinor += o.owedMinor;
  const rows = [...map.values()].sort(byUserId);
  assertBalanced(totalMinor, rows);
  return rows;
}

export function assertBalanced(totalMinor: number, rows: SplitRow[]): void {
  const paid = rows.reduce((s, r) => s + r.paidMinor, 0);
  const owed = rows.reduce((s, r) => s + r.owedMinor, 0);
  if (paid !== totalMinor || owed !== totalMinor) {
    throw new Error(`Split invariant broken: total ${totalMinor}, paid ${paid}, owed ${owed}`);
  }
}
