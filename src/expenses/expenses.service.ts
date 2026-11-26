import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, or, sql, SQL } from 'drizzle-orm';
import { ActivityService } from '../activity/activity.service';
import type { Snapshot } from '../activity/describe';
import { isCategory } from '../common/categories';
import { isValidISODate } from '../common/dates';
import { Db, Executor, InjectDb } from '../db/db.module';
import { Expense, expenses, expenseSplits, groups, users } from '../db/schema';
import type { ExpenseInput } from './expense-form';

export interface Filters {
  q?: string;
  category?: string;
  from?: string;
  to?: string;
  includeDeleted?: boolean;
}

export interface SplitWithName {
  expenseId: string;
  userId: string;
  name: string;
  paidMinor: number;
  owedMinor: number;
  splitValue: string | null;
}

export interface PaymentInput {
  fromId: string;
  toId: string;
  amountMinor: number;
  date: string;
  notes: string | null;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

@Injectable()
export class ExpensesService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly activity: ActivityService,
  ) {}

  async groupIdOf(expenseId: string): Promise<string | undefined> {
    const [row] = await this.db
      .select({ groupId: expenses.groupId })
      .from(expenses)
      .where(eq(expenses.id, expenseId));
    return row?.groupId;
  }

  async get(expenseId: string): Promise<Expense | undefined> {
    const [e] = await this.db.select().from(expenses).where(eq(expenses.id, expenseId));
    return e;
  }

  async splits(expenseIds: string[], exec: Executor = this.db): Promise<SplitWithName[]> {
    if (!expenseIds.length) return [];
    return exec
      .select({
        expenseId: expenseSplits.expenseId,
        userId: expenseSplits.userId,
        name: users.name,
        paidMinor: expenseSplits.paidMinor,
        owedMinor: expenseSplits.owedMinor,
        splitValue: expenseSplits.splitValue,
      })
      .from(expenseSplits)
      .innerJoin(users, eq(users.id, expenseSplits.userId))
      .where(inArray(expenseSplits.expenseId, expenseIds))
      .orderBy(asc(users.name));
  }

  /** Expenses and their splits in two queries, newest first. */
  async list(
    groupId: string,
    f: Filters,
  ): Promise<{ expense: Expense; splits: SplitWithName[] }[]> {
    const where: (SQL | undefined)[] = [eq(expenses.groupId, groupId)];
    if (!f.includeDeleted) where.push(isNull(expenses.deletedAt));
    if (f.q) {
      const pattern = `%${escapeLike(f.q)}%`;
      where.push(or(ilike(expenses.description, pattern), ilike(expenses.notes, pattern)));
    }
    if (f.category && isCategory(f.category)) where.push(eq(expenses.category, f.category));
    if (f.from && isValidISODate(f.from)) where.push(gte(expenses.expenseDate, f.from));
    if (f.to && isValidISODate(f.to)) where.push(lte(expenses.expenseDate, f.to));

    const rows = await this.db
      .select()
      .from(expenses)
      .where(and(...where))
      .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt))
      .limit(1000);
    const splits = await this.splits(rows.map((r) => r.id));
    const byExpense = new Map<string, SplitWithName[]>();
    for (const s of splits) {
      const list = byExpense.get(s.expenseId) ?? [];
      list.push(s);
      byExpense.set(s.expenseId, list);
    }
    return rows.map((expense) => ({ expense, splits: byExpense.get(expense.id) ?? [] }));
  }

  async create(groupId: string, actorId: string, input: ExpenseInput): Promise<Expense> {
    return this.db.transaction(async (tx) => {
      await this.lockGroup(tx, groupId);
      const [expense] = await tx
        .insert(expenses)
        .values({
          groupId,
          type: 'expense',
          description: input.description,
          amountMinor: input.amountMinor,
          category: input.category,
          splitMethod: input.method,
          expenseDate: input.expenseDate,
          notes: input.notes,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .returning();
      await this.writeSplits(tx, expense.id, input);
      await this.activity.log(tx, {
        actorId,
        action: 'expense_added',
        groupId,
        expenseId: expense.id,
        details: { description: expense.description, amountMinor: expense.amountMinor },
      });
      return expense;
    });
  }

  /** Replaces the splits atomically and keeps a before/after snapshot in the activity log. */
  async update(expense: Expense, actorId: string, input: ExpenseInput): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.lockGroup(tx, expense.groupId);
      const before = await this.snapshot(tx, expense.id);
      await tx
        .update(expenses)
        .set({
          description: input.description,
          amountMinor: input.amountMinor,
          category: input.category,
          splitMethod: input.method,
          expenseDate: input.expenseDate,
          notes: input.notes,
          updatedBy: actorId,
          updatedAt: new Date(),
        })
        .where(eq(expenses.id, expense.id));
      await tx.delete(expenseSplits).where(eq(expenseSplits.expenseId, expense.id));
      await this.writeSplits(tx, expense.id, input);
      const after = await this.snapshot(tx, expense.id);
      await this.activity.log(tx, {
        actorId,
        action: 'expense_edited',
        groupId: expense.groupId,
        expenseId: expense.id,
        details: { before, after },
      });
    });
  }

  async setDeleted(expense: Expense, actorId: string, deleted: boolean): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.lockGroup(tx, expense.groupId);
      await tx
        .update(expenses)
        .set({ deletedAt: deleted ? new Date() : null, updatedBy: actorId, updatedAt: new Date() })
        .where(eq(expenses.id, expense.id));
      await this.activity.log(tx, {
        actorId,
        action: deleted ? 'expense_deleted' : 'expense_restored',
        groupId: expense.groupId,
        expenseId: expense.id,
        details: {
          description: expense.description,
          amountMinor: expense.amountMinor,
          type: expense.type,
        },
      });
    });
  }

  /** A settle-up is an expense of type "payment": the payer paid, the receiver "owes" it back. */
  async recordPayment(
    groupId: string,
    actorId: string,
    p: PaymentInput,
    names: Map<string, string>,
  ): Promise<Expense> {
    return this.db.transaction(async (tx) => {
      await this.lockGroup(tx, groupId);
      const [expense] = await tx
        .insert(expenses)
        .values({
          groupId,
          type: 'payment',
          description: 'Payment',
          amountMinor: p.amountMinor,
          category: 'General',
          splitMethod: 'exact',
          expenseDate: p.date,
          notes: p.notes,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .returning();
      await this.writeSplits(tx, expense.id, {
        amountMinor: p.amountMinor,
        rows: [
          { userId: p.fromId, paidMinor: p.amountMinor, owedMinor: 0, splitValue: null },
          { userId: p.toId, paidMinor: 0, owedMinor: p.amountMinor, splitValue: null },
        ],
      });
      await this.activity.log(tx, {
        actorId,
        action: 'payment_added',
        groupId,
        expenseId: expense.id,
        details: {
          fromId: p.fromId,
          fromName: names.get(p.fromId) ?? '',
          toId: p.toId,
          toName: names.get(p.toId) ?? '',
          amountMinor: p.amountMinor,
        },
      });
      return expense;
    });
  }

  // --- internals -------------------------------------------------------------------------------

  /** Shared lock: blocks member removal (which takes FOR UPDATE) while money is being written. */
  private async lockGroup(tx: Executor, groupId: string): Promise<void> {
    await tx.select({ id: groups.id }).from(groups).where(eq(groups.id, groupId)).for('share');
  }

  private async writeSplits(
    tx: Executor,
    expenseId: string,
    input: Pick<ExpenseInput, 'amountMinor' | 'rows'>,
  ): Promise<void> {
    await tx.insert(expenseSplits).values(
      input.rows.map((r) => ({
        expenseId,
        userId: r.userId,
        paidMinor: r.paidMinor,
        owedMinor: r.owedMinor,
        splitValue: r.splitValue,
      })),
    );
    // Belt and braces: re-check the invariant in the database before committing.
    const [sum] = await tx
      .select({
        paid: sql<number>`coalesce(sum(${expenseSplits.paidMinor}), 0)`.mapWith(Number),
        owed: sql<number>`coalesce(sum(${expenseSplits.owedMinor}), 0)`.mapWith(Number),
      })
      .from(expenseSplits)
      .where(eq(expenseSplits.expenseId, expenseId));
    if (sum.paid !== input.amountMinor || sum.owed !== input.amountMinor) {
      throw new Error(
        `Split invariant failed for ${expenseId}: paid ${sum.paid}, owed ${sum.owed}, total ${input.amountMinor}`,
      );
    }
  }

  private async snapshot(tx: Executor, expenseId: string): Promise<Snapshot> {
    const [e] = await tx.select().from(expenses).where(eq(expenses.id, expenseId));
    const splits = await this.splits([expenseId], tx);
    return {
      description: e.description,
      amountMinor: e.amountMinor,
      category: e.category,
      expenseDate: e.expenseDate,
      splitMethod: e.splitMethod,
      notes: e.notes,
      splits: splits.map((s) => ({
        userId: s.userId,
        name: s.name,
        paidMinor: s.paidMinor,
        owedMinor: s.owedMinor,
      })),
    };
  }
}
