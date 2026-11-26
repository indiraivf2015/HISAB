import { CATEGORIES, isCategory } from '../common/categories';
import { checkExpenseDate, todayISO } from '../common/dates';
import type { Expense } from '../db/schema';
import {
  buildSplitRows,
  computeOwedShares,
  computePaidShares,
  formatPercent,
  formatPlain,
  LedgerError,
  Method,
  parseMoney,
  parsePercent,
  parseShares,
  Participant,
  Payer,
  SplitRow,
} from '../ledger';
import type { ExpenseFormDto } from './expenses.dto';

export const METHODS: { value: Method; label: string }[] = [
  { value: 'equal', label: 'Equally' },
  { value: 'exact', label: 'Exact amounts' },
  { value: 'percent', label: 'Percentages' },
  { value: 'shares', label: 'Shares' },
];

const isMethod = (v: string): v is Method => METHODS.some((m) => m.value === v);

export interface FormMember {
  id: string;
  name: string;
  /** Not in the group any more, but part of this expense already. */
  former?: boolean;
}

export interface FormRow extends FormMember {
  isMe: boolean;
  included: boolean;
  paid: string;
  exact: string;
  percent: string;
  shares: string;
  error?: string;
  paidError?: string;
}

export interface ExpenseFormView {
  values: {
    description: string;
    amount: string;
    date: string;
    category: string;
    payer: string;
    method: Method;
    notes: string;
  };
  rows: FormRow[];
  errors: Record<string, string>;
}

export interface ExpenseInput {
  description: string;
  amountMinor: number;
  expenseDate: string;
  category: string;
  notes: string | null;
  method: Method;
  rows: (SplitRow & { splitValue: string | null })[];
}

const pick = (rec: Record<string, unknown> | undefined, key: string): string => {
  const v = rec?.[key];
  return typeof v === 'string' ? v.trim() : '';
};

export function blankForm(members: FormMember[], meId: string): ExpenseFormView {
  return {
    values: {
      description: '',
      amount: '',
      date: todayISO(),
      category: 'General',
      payer: members.some((m) => m.id === meId) ? meId : (members[0]?.id ?? ''),
      method: 'equal',
      notes: '',
    },
    rows: members.map((m) => ({
      ...m,
      isMe: m.id === meId,
      included: true,
      paid: '',
      exact: '',
      percent: '',
      shares: '1',
    })),
    errors: {},
  };
}

const tidyNumeric = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

/** Pre-fill the form from an existing expense, so editing shows exactly what was entered. */
export function formFromExpense(
  e: Expense,
  splits: { userId: string; paidMinor: number; owedMinor: number; splitValue: string | null }[],
  members: FormMember[],
  meId: string,
): ExpenseFormView {
  const byUser = new Map(splits.map((s) => [s.userId, s]));
  const payers = splits.filter((s) => s.paidMinor > 0);
  return {
    values: {
      description: e.description,
      amount: formatPlain(e.amountMinor),
      date: e.expenseDate,
      category: e.category,
      payer: payers.length === 1 ? payers[0].userId : 'multiple',
      method: e.splitMethod,
      notes: e.notes ?? '',
    },
    rows: members.map((m) => {
      const s = byUser.get(m.id);
      const included = !!s && (s.owedMinor > 0 || s.splitValue !== null);
      return {
        ...m,
        isMe: m.id === meId,
        included,
        paid: s && s.paidMinor > 0 ? formatPlain(s.paidMinor) : '',
        exact: s && s.owedMinor > 0 ? formatPlain(s.owedMinor) : '',
        percent: e.splitMethod === 'percent' && s?.splitValue ? tidyNumeric(s.splitValue) : '',
        shares: e.splitMethod === 'shares' && s?.splitValue ? tidyNumeric(s.splitValue) : '1',
      };
    }),
    errors: {},
  };
}

/**
 * Validate a submitted expense form. Returns the view (always, with the person's input kept) and,
 * when everything checks out, the input ready to write. Only ids in `members` are accepted.
 */
export function parseExpenseForm(
  body: ExpenseFormDto,
  members: FormMember[],
  meId: string,
): { view: ExpenseFormView; input?: ExpenseInput } {
  const errors: Record<string, string> = {};
  const method: Method = isMethod(body.method) ? body.method : 'equal';
  const values = {
    description: body.description.trim(),
    amount: body.amount.trim(),
    date: body.date.trim(),
    category: body.category,
    payer: body.payer,
    method,
    notes: (body.notes ?? '').trim(),
  };

  if (!values.description) errors.description = 'What was this for?';
  else if (values.description.length > 120) errors.description = 'Keep it under 120 characters';

  const amount = parseMoney(values.amount);
  if (!amount.ok) errors.amount = amount.error;

  const dateErr = checkExpenseDate(values.date);
  if (dateErr) errors.date = dateErr;

  if (!isCategory(values.category)) errors.category = 'Pick a category';
  if (values.notes.length > 1000) errors.notes = 'Notes can be up to 1000 characters';
  if (!isMethod(body.method)) errors.split = 'Pick how to split it';

  const rows: FormRow[] = members.map((m) => ({
    ...m,
    isMe: m.id === meId,
    included: pick(body.include, m.id) !== '',
    paid: pick(body.paid, m.id),
    exact: pick(body.exact, m.id),
    percent: pick(body.percent, m.id),
    shares: pick(body.shares, m.id) || '1',
  }));

  // Who paid
  const payers: Payer[] = [];
  if (values.payer === 'multiple') {
    for (const r of rows) {
      if (!r.paid) continue;
      const p = parseMoney(r.paid);
      if (p.ok) payers.push({ userId: r.id, paidMinor: p.value });
      else r.paidError = p.error;
    }
    if (rows.some((r) => r.paidError)) errors.payers = 'Fix the amounts below';
  } else if (!members.some((m) => m.id === values.payer)) {
    errors.payers = 'Pick who paid';
  } else if (amount.ok) {
    payers.push({ userId: values.payer, paidMinor: amount.value });
  }

  // Who owes
  const participants: Participant[] = [];
  const splitValue = new Map<string, string | null>();
  for (const r of rows.filter((x) => x.included)) {
    if (method === 'equal') {
      participants.push({ userId: r.id });
      splitValue.set(r.id, null);
    } else if (method === 'exact') {
      const p = parseMoney(r.exact);
      if (p.ok) participants.push({ userId: r.id, value: p.value });
      else r.error = r.exact ? p.error : 'Enter an amount, or untick them';
      splitValue.set(r.id, null);
    } else if (method === 'percent') {
      const p = parsePercent(r.percent);
      if (p.ok) {
        participants.push({ userId: r.id, value: p.value });
        splitValue.set(r.id, formatPercent(p.value));
      } else r.error = p.error;
    } else {
      const p = parseShares(r.shares);
      if (p.ok) {
        participants.push({ userId: r.id, value: p.value });
        splitValue.set(r.id, String(p.value));
      } else r.error = p.error;
    }
  }
  if (!errors.split && rows.some((r) => r.error)) errors.split = 'Fix the values below';

  const view: ExpenseFormView = { values, rows, errors };
  if (Object.keys(errors).length || !amount.ok) return { view };

  let paid: Payer[] = [];
  let owed: ReturnType<typeof computeOwedShares> = [];
  try {
    paid = computePaidShares(amount.value, payers);
  } catch (e) {
    if (!(e instanceof LedgerError)) throw e;
    errors[e.field === 'amount' ? 'amount' : 'payers'] = e.message;
  }
  try {
    owed = computeOwedShares(amount.value, method, participants);
  } catch (e) {
    if (!(e instanceof LedgerError)) throw e;
    errors[e.field === 'amount' ? 'amount' : 'split'] = e.message;
  }
  if (Object.keys(errors).length) return { view };

  const splitRows = buildSplitRows(amount.value, paid, owed).map((r) => ({
    ...r,
    splitValue: splitValue.get(r.userId) ?? null,
  }));

  return {
    view,
    input: {
      description: values.description,
      amountMinor: amount.value,
      expenseDate: values.date,
      category: values.category,
      notes: values.notes || null,
      method,
      rows: splitRows,
    },
  };
}

export const categoryOptions = (selected: string) =>
  CATEGORIES.map((c) => ({ value: c, selected: c === selected }));
