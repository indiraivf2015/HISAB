import { monthLabel } from '../common/dates';
import type { Expense } from '../db/schema';
import type { SplitWithName } from '../expenses/expenses.service';
import { formatPlain, type Transfer } from '../ledger';

export interface BalanceLine {
  text: string;
  amountMinor: number;
  /** pos = money coming to the viewer, neg = viewer owes, zero = between two other people */
  tone: 'pos' | 'neg' | 'zero';
  /** Whose avatar to show next to the line. */
  person: string;
  settleHref?: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const nameOf = (names: Map<string, string>, id: string) => names.get(id) ?? 'Someone';

/** "You owe Priya", "Ravi owes you", "Ravi owes Priya". The amount is rendered after the text. */
export function debtLine(
  t: Transfer,
  meId: string,
  names: Map<string, string>,
  groupId?: string,
): BalanceLine {
  const settleHref = groupId
    ? `/groups/${groupId}/settle?from=${t.from}&to=${t.to}&amount=${formatPlain(t.amountMinor)}`
    : undefined;
  if (t.from === meId)
    return {
      text: `You owe ${nameOf(names, t.to)}`,
      person: nameOf(names, t.to),
      amountMinor: t.amountMinor,
      tone: 'neg',
      settleHref,
    };
  if (t.to === meId)
    return {
      text: `${nameOf(names, t.from)} owes you`,
      person: nameOf(names, t.from),
      amountMinor: t.amountMinor,
      tone: 'pos',
      settleHref,
    };
  return {
    text: `${nameOf(names, t.from)} owes ${nameOf(names, t.to)}`,
    person: nameOf(names, t.from),
    amountMinor: t.amountMinor,
    tone: 'zero',
    settleHref,
  };
}

/** A person's standing relative to the viewer, across groups: positive = they owe the viewer. */
export function personLine(otherName: string, amount: number): BalanceLine {
  return amount > 0
    ? { text: `${otherName} owes you`, amountMinor: amount, tone: 'pos', person: otherName }
    : { text: `You owe ${otherName}`, amountMinor: -amount, tone: 'neg', person: otherName };
}

/** "You are owed ₹200.00" / "Ravi owes ₹50.00". Pass "You" for the viewer, otherwise a name. */
export function netSummary(
  net: number,
  subject: string,
): { text: string; amountMinor: number; tone: BalanceLine['tone'] } {
  const you = subject === 'You';
  if (net > 0)
    return { text: you ? 'You are owed' : `${subject} is owed`, amountMinor: net, tone: 'pos' };
  if (net < 0) return { text: you ? 'You owe' : `${subject} owes`, amountMinor: -net, tone: 'neg' };
  return {
    text: you ? 'You are settled up' : `${subject} is settled up`,
    amountMinor: 0,
    tone: 'zero',
  };
}

export interface ExpenseItem {
  id: string;
  date: string;
  day: string;
  mon: string;
  description: string;
  category: string;
  isPayment: boolean;
  deleted: boolean;
  amountMinor: number;
  summary: string;
  mine: { label: string; amountMinor: number | null; tone: BalanceLine['tone'] };
}

export function expenseItem(e: Expense, splits: SplitWithName[], meId: string): ExpenseItem {
  const who = (s: SplitWithName) => (s.userId === meId ? 'You' : s.name);
  const payers = splits.filter((s) => s.paidMinor > 0);
  const mineRow = splits.find((s) => s.userId === meId);

  let summary: string;
  let mine: ExpenseItem['mine'];

  if (e.type === 'payment') {
    const from = payers[0];
    const to = splits.find((s) => s.owedMinor > 0);
    summary = from && to ? `${who(from)} paid ${to.userId === meId ? 'you' : to.name}` : 'Payment';
    if (from?.userId === meId)
      mine = { label: 'you paid', amountMinor: e.amountMinor, tone: 'zero' };
    else if (to?.userId === meId)
      mine = { label: 'you received', amountMinor: e.amountMinor, tone: 'zero' };
    else mine = { label: 'not involved', amountMinor: null, tone: 'zero' };
  } else {
    summary = payers.length === 1 ? `${who(payers[0])} paid` : `${payers.length} people paid`;
    const net = mineRow ? mineRow.paidMinor - mineRow.owedMinor : 0;
    if (!mineRow) mine = { label: 'not involved', amountMinor: null, tone: 'zero' };
    else if (net > 0) mine = { label: 'you lent', amountMinor: net, tone: 'pos' };
    else if (net < 0) mine = { label: 'you borrowed', amountMinor: -net, tone: 'neg' };
    else mine = { label: 'you’re even', amountMinor: null, tone: 'zero' };
  }

  const [, m, d] = e.expenseDate.split('-').map(Number);
  return {
    id: e.id,
    date: e.expenseDate,
    day: String(d),
    mon: MONTHS[m - 1] ?? '',
    description: e.description,
    category: e.category,
    isPayment: e.type === 'payment',
    deleted: !!e.deletedAt,
    amountMinor: e.amountMinor,
    summary,
    mine,
  };
}

/** Bucket items by calendar month, keeping the incoming (newest-first) order. */
export function byMonth<T extends { date: string }>(items: T[]): { label: string; items: T[] }[] {
  const out: { label: string; items: T[] }[] = [];
  for (const item of items) {
    const label = monthLabel(item.date);
    const last = out[out.length - 1];
    if (last && last.label === label) last.items.push(item);
    else out.push({ label, items: [item] });
  }
  return out;
}
