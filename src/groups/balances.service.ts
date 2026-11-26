import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Db, Executor, InjectDb } from '../db/db.module';
import { expenses, expenseSplits } from '../db/schema';
import {
  assertZeroSum,
  LedgerExpense,
  netBalances,
  Nets,
  pairwiseDebts,
  simplifyDebts,
  Transfer,
} from '../ledger';

export interface GroupLike {
  id: string;
  simplifyDebts: boolean;
}

@Injectable()
export class BalancesService {
  constructor(@InjectDb() private readonly db: Db) {}

  /** Σpaid − Σowed per person over the group's non-deleted rows, computed in Postgres. */
  async groupNetBalances(groupId: string, exec: Executor = this.db): Promise<Nets> {
    const rows = await exec
      .select({
        userId: expenseSplits.userId,
        net: sql<number>`sum(${expenseSplits.paidMinor} - ${expenseSplits.owedMinor})`.mapWith(
          Number,
        ),
      })
      .from(expenseSplits)
      .innerJoin(expenses, eq(expenses.id, expenseSplits.expenseId))
      .where(and(eq(expenses.groupId, groupId), isNull(expenses.deletedAt)))
      .groupBy(expenseSplits.userId);
    const nets: Nets = new Map(rows.map((r) => [r.userId, r.net]));
    assertZeroSum(nets);
    return nets;
  }

  /** Every non-deleted expense with its splits, for several groups, in a single query. */
  async ledgers(groupIds: string[]): Promise<Map<string, LedgerExpense[]>> {
    const out = new Map<string, LedgerExpense[]>(groupIds.map((id) => [id, []]));
    if (!groupIds.length) return out;
    const rows = await this.db
      .select({
        groupId: expenses.groupId,
        expenseId: expenseSplits.expenseId,
        userId: expenseSplits.userId,
        paidMinor: expenseSplits.paidMinor,
        owedMinor: expenseSplits.owedMinor,
      })
      .from(expenseSplits)
      .innerJoin(expenses, eq(expenses.id, expenseSplits.expenseId))
      .where(and(inArray(expenses.groupId, groupIds), isNull(expenses.deletedAt)));

    const byExpense = new Map<string, LedgerExpense>();
    for (const r of rows) {
      let e = byExpense.get(r.expenseId);
      if (!e) {
        e = { id: r.expenseId, deletedAt: null, splits: [] };
        byExpense.set(r.expenseId, e);
        out.get(r.groupId)?.push(e);
      }
      e.splits.push({ userId: r.userId, paidMinor: r.paidMinor, owedMinor: r.owedMinor });
    }
    return out;
  }

  /** The debts a group shows: simplified, or raw per-expense pairs, depending on its setting. */
  debts(group: GroupLike, ledger: LedgerExpense[]): Transfer[] {
    return group.simplifyDebts ? simplifyDebts(netBalances(ledger)) : pairwiseDebts(ledger);
  }

  async groupState(group: GroupLike): Promise<{ nets: Nets; debts: Transfer[] }> {
    const ledger = (await this.ledgers([group.id])).get(group.id) ?? [];
    return { nets: netBalances(ledger), debts: this.debts(group, ledger) };
  }
}
