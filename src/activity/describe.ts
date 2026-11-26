import { formatMoney } from '../ledger/money';
import type { ActivityRow } from './activity.service';

export interface Snapshot {
  description: string;
  amountMinor: number;
  category: string;
  expenseDate: string;
  splitMethod: string;
  notes: string | null;
  splits: { userId: string; name: string; paidMinor: number; owedMinor: number }[];
}

export interface ActivityView {
  id: string;
  who: string;
  /** Real name of the actor, even when `who` says "You" (for the avatar). */
  actorName: string;
  text: string;
  subject: string | null;
  href: string | null;
  changes: string[];
  groupName: string | null;
  groupHref: string | null;
  createdAt: Date;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const amt = (v: unknown): string => (typeof v === 'number' ? formatMoney(v) : '');

const METHOD: Record<string, string> = {
  equal: 'split equally',
  exact: 'exact amounts',
  percent: 'percentages',
  shares: 'shares',
};

/** Human-readable list of what changed between two snapshots of an expense. */
export function diffSnapshots(before: Snapshot, after: Snapshot): string[] {
  const out: string[] = [];
  if (before.description !== after.description) out.push(`renamed from “${before.description}”`);
  if (before.amountMinor !== after.amountMinor)
    out.push(`amount ${formatMoney(before.amountMinor)} → ${formatMoney(after.amountMinor)}`);
  if (before.expenseDate !== after.expenseDate)
    out.push(`date ${before.expenseDate} → ${after.expenseDate}`);
  if (before.category !== after.category)
    out.push(`category ${before.category} → ${after.category}`);
  if (before.splitMethod !== after.splitMethod)
    out.push(
      `now ${METHOD[after.splitMethod] ?? after.splitMethod} (was ${METHOD[before.splitMethod] ?? before.splitMethod})`,
    );
  if ((before.notes ?? '') !== (after.notes ?? '')) out.push('notes changed');

  const key = (s: Snapshot) =>
    s.splits
      .map((r) => `${r.userId}:${r.paidMinor}:${r.owedMinor}`)
      .sort()
      .join(',');
  if (
    key(before) !== key(after) &&
    before.amountMinor === after.amountMinor &&
    before.splitMethod === after.splitMethod
  ) {
    out.push('who paid or owes changed');
  }
  return out;
}

export function describeActivity(row: ActivityRow, viewerId: string): ActivityView {
  const d = row.details;
  const you = row.actorId === viewerId;
  const who = you ? 'You' : row.actorName;
  const target = (id: unknown, name: unknown) => (id === viewerId ? 'you' : str(name));
  const expenseHref = row.expenseId ? `/expenses/${row.expenseId}` : null;

  let text = '';
  let subject: string | null = null;
  let href: string | null = null;
  let changes: string[] = [];

  switch (row.action) {
    case 'user_created':
      text = `added ${str(d.name)} (${str(d.email)}) as ${str(d.role)}`;
      break;
    case 'user_deactivated':
      text = `deactivated ${str(d.name)}`;
      break;
    case 'user_reactivated':
      text = `reactivated ${str(d.name)}`;
      break;
    case 'password_reset':
      text = `reset the password for ${str(d.name)}`;
      break;
    case 'group_created':
      text = 'created the group';
      break;
    case 'member_added':
      text =
        d.via === 'link'
          ? 'joined using the share link'
          : `added ${target(d.userId, d.name)} to the group`;
      break;
    case 'member_removed':
      text = `removed ${target(d.userId, d.name)} from the group`;
      break;
    case 'expense_added':
      text = `added ${amt(d.amountMinor)}`;
      subject = str(d.description);
      href = expenseHref;
      break;
    case 'expense_edited': {
      text = 'edited';
      const before = d.before as Snapshot | undefined;
      const after = d.after as Snapshot | undefined;
      subject = after?.description ?? null;
      href = expenseHref;
      if (before && after) changes = diffSnapshots(before, after);
      break;
    }
    case 'expense_deleted':
      text = 'deleted';
      subject = str(d.description);
      href = expenseHref;
      break;
    case 'expense_restored':
      text = 'restored';
      subject = str(d.description);
      href = expenseHref;
      break;
    case 'payment_added': {
      const from = d.fromId === viewerId ? 'you' : str(d.fromName);
      const to = d.toId === viewerId ? 'you' : str(d.toName);
      text = `recorded that ${from} paid ${to} ${amt(d.amountMinor)}`;
      href = expenseHref;
      break;
    }
    case 'comment_added':
      text = `commented on`;
      subject = str(d.description);
      href = expenseHref;
      if (d.excerpt) changes = [`“${str(d.excerpt)}”`];
      break;
  }

  return {
    id: row.id,
    who,
    actorName: row.actorName,
    text,
    subject,
    href,
    changes,
    groupName: row.groupName,
    groupHref: row.groupId ? `/groups/${row.groupId}` : null,
    createdAt: row.createdAt,
  };
}
