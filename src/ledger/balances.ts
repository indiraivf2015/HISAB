import type { SplitRow } from './split';

export interface LedgerExpense {
  id: string;
  deletedAt: Date | null;
  splits: SplitRow[];
}

/** `from` pays `to`. */
export interface Transfer {
  from: string;
  to: string;
  amountMinor: number;
}

export type Nets = Map<string, number>;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Net per person: Σpaid − Σowed over non-deleted expenses. Positive = is owed money. */
export function netBalances(expenses: LedgerExpense[]): Nets {
  const nets: Nets = new Map();
  for (const e of expenses) {
    if (e.deletedAt) continue;
    for (const s of e.splits) {
      nets.set(s.userId, (nets.get(s.userId) ?? 0) + s.paidMinor - s.owedMinor);
    }
  }
  assertZeroSum(nets);
  return nets;
}

export function assertZeroSum(nets: Nets): void {
  let sum = 0;
  for (const v of nets.values()) sum += v;
  if (sum !== 0) throw new Error(`Balances do not sum to zero (off by ${sum} paise)`);
}

/**
 * Greedy settlement: match the biggest debtor with the biggest creditor, move the smaller of the
 * two amounts, repeat. Every step clears at least one person, so n people need at most n−1
 * transfers. Ties break on user id so the output is stable.
 */
export function simplifyDebts(nets: Nets): Transfer[] {
  assertZeroSum(nets);
  const creditors: { id: string; amt: number }[] = [];
  const debtors: { id: string; amt: number }[] = [];
  for (const [id, v] of nets) {
    if (v > 0) creditors.push({ id, amt: v });
    else if (v < 0) debtors.push({ id, amt: -v });
  }
  const order = (a: { id: string; amt: number }, b: { id: string; amt: number }) =>
    b.amt - a.amt || cmp(a.id, b.id);

  const out: Transfer[] = [];
  while (creditors.length && debtors.length) {
    creditors.sort(order);
    debtors.sort(order);
    const c = creditors[0];
    const d = debtors[0];
    const amt = Math.min(c.amt, d.amt);
    out.push({ from: d.id, to: c.id, amountMinor: amt });
    c.amt -= amt;
    d.amt -= amt;
    if (c.amt === 0) creditors.shift();
    if (d.amt === 0) debtors.shift();
  }
  return out;
}

/**
 * Who owes whom without cross-expense simplification. Inside each expense, people who owe are
 * matched to people who paid (the greedy rule above, so a single-payer expense is simply "everyone
 * owes the payer their share"). Pairs are then summed across expenses and opposite directions
 * cancel: if A owes B ₹100 and B owes A ₹30, the result is A owes B ₹70.
 */
export function pairwiseDebts(expenses: LedgerExpense[]): Transfer[] {
  const pair = new Map<string, number>();
  for (const e of expenses) {
    if (e.deletedAt) continue;
    const nets: Nets = new Map();
    for (const s of e.splits)
      nets.set(s.userId, (nets.get(s.userId) ?? 0) + s.paidMinor - s.owedMinor);
    for (const t of simplifyDebts(nets)) {
      const [a, b] = t.from < t.to ? [t.from, t.to] : [t.to, t.from];
      const key = `${a}|${b}`;
      // positive = a owes b
      pair.set(key, (pair.get(key) ?? 0) + (t.from === a ? t.amountMinor : -t.amountMinor));
    }
  }
  const out: Transfer[] = [];
  for (const [key, v] of pair) {
    if (v === 0) continue;
    const [a, b] = key.split('|');
    out.push(v > 0 ? { from: a, to: b, amountMinor: v } : { from: b, to: a, amountMinor: -v });
  }
  return out.sort((x, y) => cmp(x.from, y.from) || cmp(x.to, y.to));
}

/** Net nets implied by a list of transfers. Used to check simplification preserved balances. */
export function netsFromTransfers(transfers: Transfer[]): Nets {
  const nets: Nets = new Map();
  for (const t of transfers) {
    nets.set(t.from, (nets.get(t.from) ?? 0) - t.amountMinor);
    nets.set(t.to, (nets.get(t.to) ?? 0) + t.amountMinor);
  }
  return nets;
}

/**
 * From one person's point of view: other person → amount. Positive = they owe you,
 * negative = you owe them. Sum several groups' transfers by calling this on the concatenation.
 */
export function balancesFor(userId: string, transfers: Transfer[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of transfers) {
    if (t.to === userId) out.set(t.from, (out.get(t.from) ?? 0) + t.amountMinor);
    else if (t.from === userId) out.set(t.to, (out.get(t.to) ?? 0) - t.amountMinor);
  }
  for (const [k, v] of out) if (v === 0) out.delete(k);
  return out;
}
