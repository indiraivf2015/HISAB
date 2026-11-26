import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Db, Executor, InjectDb } from '../db/db.module';
import { activityLog, ActivityAction, groupMembers, groups, users } from '../db/schema';

export interface LogEntry {
  actorId: string;
  action: ActivityAction;
  groupId?: string | null;
  expenseId?: string | null;
  details?: Record<string, unknown>;
}

export interface ActivityRow {
  id: string;
  action: ActivityAction;
  actorId: string;
  actorName: string;
  groupId: string | null;
  groupName: string | null;
  expenseId: string | null;
  details: Record<string, unknown>;
  createdAt: Date;
}

@Injectable()
export class ActivityService {
  constructor(@InjectDb() private readonly db: Db) {}

  /** Always called with the caller's transaction so the log row commits with the change. */
  async log(tx: Executor, entry: LogEntry): Promise<void> {
    await tx.insert(activityLog).values({
      actorId: entry.actorId,
      action: entry.action,
      groupId: entry.groupId ?? null,
      expenseId: entry.expenseId ?? null,
      details: entry.details ?? {},
    });
  }

  private baseQuery() {
    const actor = alias(users, 'actor');
    return this.db
      .select({
        id: activityLog.id,
        action: activityLog.action,
        actorId: activityLog.actorId,
        actorName: actor.name,
        groupId: activityLog.groupId,
        groupName: groups.name,
        expenseId: activityLog.expenseId,
        details: activityLog.details,
        createdAt: activityLog.createdAt,
      })
      .from(activityLog)
      .innerJoin(actor, eq(actor.id, activityLog.actorId))
      .leftJoin(groups, eq(groups.id, activityLog.groupId))
      .$dynamic();
  }

  /** Activity in the groups this user currently belongs to, plus anything they did themselves. */
  async forUser(userId: string, limit = 100): Promise<ActivityRow[]> {
    const myGroups = this.db
      .select({ id: groupMembers.groupId })
      .from(groupMembers)
      .where(and(eq(groupMembers.userId, userId), isNull(groupMembers.leftAt)));
    return this.baseQuery()
      .where(
        or(
          inArray(activityLog.groupId, myGroups),
          and(isNull(activityLog.groupId), eq(activityLog.actorId, userId)),
        ),
      )
      .orderBy(desc(activityLog.createdAt))
      .limit(limit);
  }

  async forExpense(expenseId: string): Promise<ActivityRow[]> {
    return this.baseQuery()
      .where(eq(activityLog.expenseId, expenseId))
      .orderBy(desc(activityLog.createdAt));
  }

  async all(limit = 200): Promise<ActivityRow[]> {
    return this.baseQuery().orderBy(desc(activityLog.createdAt)).limit(limit);
  }
}
