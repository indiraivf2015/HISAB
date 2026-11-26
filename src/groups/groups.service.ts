import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { and, asc, desc, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { ActivityService } from '../activity/activity.service';
import { Db, InjectDb } from '../db/db.module';
import { expenses, Group, groupMembers, groups, users } from '../db/schema';
import { formatMoney } from '../ledger';
import { BalancesService } from './balances.service';

const newInviteToken = () => randomBytes(18).toString('base64url');

export interface Member {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
}

@Injectable()
export class GroupsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly activity: ActivityService,
    private readonly balances: BalancesService,
  ) {}

  async exists(groupId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: groups.id })
      .from(groups)
      .where(eq(groups.id, groupId));
    return !!row;
  }

  async isMember(groupId: string, userId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ g: groupMembers.groupId })
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, groupId),
          eq(groupMembers.userId, userId),
          isNull(groupMembers.leftAt),
        ),
      );
    return !!row;
  }

  async get(groupId: string): Promise<Group | undefined> {
    const [g] = await this.db.select().from(groups).where(eq(groups.id, groupId));
    return g;
  }

  // ---- Share links ---------------------------------------------------------------------------

  /** The group's share-link token, created the first time someone asks for it. */
  async inviteToken(groupId: string): Promise<string> {
    const [g] = await this.db
      .select({ token: groups.inviteToken })
      .from(groups)
      .where(eq(groups.id, groupId));
    if (g?.token) return g.token;
    await this.db
      .update(groups)
      .set({ inviteToken: newInviteToken() })
      .where(and(eq(groups.id, groupId), isNull(groups.inviteToken)));
    const [again] = await this.db
      .select({ token: groups.inviteToken })
      .from(groups)
      .where(eq(groups.id, groupId));
    return again.token as string;
  }

  /** New token: every link shared so far stops working. */
  async resetInvite(groupId: string): Promise<void> {
    await this.db
      .update(groups)
      .set({ inviteToken: newInviteToken(), updatedAt: new Date() })
      .where(eq(groups.id, groupId));
  }

  async findByInvite(token: string): Promise<Group | undefined> {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return undefined;
    const [g] = await this.db.select().from(groups).where(eq(groups.inviteToken, token));
    return g;
  }

  /** Current member names for several groups at once (for avatar stacks). */
  async memberNames(groupIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>(groupIds.map((id) => [id, []]));
    if (!groupIds.length) return out;
    const rows = await this.db
      .select({ groupId: groupMembers.groupId, name: users.name })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(and(inArray(groupMembers.groupId, groupIds), isNull(groupMembers.leftAt)))
      .orderBy(asc(groupMembers.joinedAt));
    for (const r of rows) out.get(r.groupId)?.push(r.name);
    return out;
  }

  /** Groups this person currently belongs to, alphabetical. */
  listForUser(userId: string) {
    return this.db
      .select({
        id: groups.id,
        name: groups.name,
        simplifyDebts: groups.simplifyDebts,
        memberCount: sql<number>`(select count(*)::int from ${groupMembers} gm where gm.group_id = ${groups.id} and gm.left_at is null)`,
      })
      .from(groups)
      .innerJoin(groupMembers, eq(groupMembers.groupId, groups.id))
      .where(and(eq(groupMembers.userId, userId), isNull(groupMembers.leftAt)))
      .orderBy(asc(groups.name));
  }

  members(groupId: string): Promise<Member[]> {
    return this.db
      .select({ id: users.id, name: users.name, email: users.email, isActive: users.isActive })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(and(eq(groupMembers.groupId, groupId), isNull(groupMembers.leftAt)))
      .orderBy(asc(users.name));
  }

  /** Active users who aren't in the group yet. */
  async candidates(groupId: string): Promise<{ id: string; name: string; email: string }[]> {
    const current = this.db
      .select({ id: groupMembers.userId })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), isNull(groupMembers.leftAt)));
    return this.db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(and(eq(users.isActive, true), notInArray(users.id, current)))
      .orderBy(asc(users.name));
  }

  /** Everyone active except the person creating the group. */
  candidatesForNewGroup(meId: string): Promise<{ id: string; name: string; email: string }[]> {
    return this.db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(and(eq(users.isActive, true), ne(users.id, meId)))
      .orderBy(asc(users.name));
  }

  async names(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows = await this.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, ids));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async create(name: string, creatorId: string, memberIds: string[]): Promise<Group> {
    const wanted = [...new Set(memberIds.filter((id) => id !== creatorId))];
    const others = wanted.length
      ? await this.db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(and(inArray(users.id, wanted), eq(users.isActive, true)))
      : [];

    return this.db.transaction(async (tx) => {
      const [group] = await tx
        .insert(groups)
        .values({ name, createdBy: creatorId, inviteToken: newInviteToken() })
        .returning();
      await tx
        .insert(groupMembers)
        .values(
          [creatorId, ...others.map((o) => o.id)].map((userId) => ({ groupId: group.id, userId })),
        );
      await this.activity.log(tx, {
        actorId: creatorId,
        action: 'group_created',
        groupId: group.id,
        details: { name },
      });
      for (const o of others) {
        await this.activity.log(tx, {
          actorId: creatorId,
          action: 'member_added',
          groupId: group.id,
          details: { userId: o.id, name: o.name },
        });
      }
      return group;
    });
  }

  async updateSettings(groupId: string, name: string, simplifyDebts: boolean): Promise<void> {
    await this.db
      .update(groups)
      .set({ name, simplifyDebts, updatedAt: new Date() })
      .where(eq(groups.id, groupId));
  }

  /** Returns an error message, or null on success. */
  async addMember(
    groupId: string,
    userId: string,
    actorId: string,
    via?: 'link',
  ): Promise<string | null> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!user || !user.isActive) return 'Pick someone with an active account.';
    const [existing] = await this.db
      .select()
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
    if (existing && !existing.leftAt) return `${user.name} is already in this group.`;

    await this.db.transaction(async (tx) => {
      if (existing) {
        await tx
          .update(groupMembers)
          .set({ leftAt: null, joinedAt: new Date() })
          .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
      } else {
        await tx.insert(groupMembers).values({ groupId, userId });
      }
      await this.activity.log(tx, {
        actorId,
        action: 'member_added',
        groupId,
        details: { userId, name: user.name, ...(via ? { via } : {}) },
      });
    });
    return null;
  }

  /** Only allowed when the person's balance in the group is exactly zero. */
  async removeMember(groupId: string, userId: string, actorId: string): Promise<string | null> {
    const members = await this.members(groupId);
    const member = members.find((m) => m.id === userId);
    if (!member) return 'That person isn’t in this group.';
    if (members.length === 1) return 'A group needs at least one member.';

    return this.db.transaction(async (tx) => {
      // Lock the group row so no expense lands between the balance check and the removal.
      await tx.select({ id: groups.id }).from(groups).where(eq(groups.id, groupId)).for('update');
      const net = (await this.balances.groupNetBalances(groupId, tx)).get(userId) ?? 0;
      if (net !== 0) {
        const how =
          net > 0 ? `is still owed ${formatMoney(net)}` : `still owes ${formatMoney(-net)}`;
        return `${member.name} ${how} in this group. Settle up before removing them.`;
      }
      await tx
        .update(groupMembers)
        .set({ leftAt: new Date() })
        .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
      await this.activity.log(tx, {
        actorId,
        action: 'member_removed',
        groupId,
        details: { userId, name: member.name },
      });
      return null;
    });
  }

  adminOverview() {
    const creator = alias(users, 'creator');
    return this.db
      .select({
        id: groups.id,
        name: groups.name,
        createdAt: groups.createdAt,
        creatorName: creator.name,
        memberCount: sql<number>`(select count(*)::int from ${groupMembers} gm where gm.group_id = ${groups.id} and gm.left_at is null)`,
        expenseCount: sql<number>`(select count(*)::int from ${expenses} e where e.group_id = ${groups.id} and e.deleted_at is null and e.type = 'expense')`,
        totalMinor:
          sql<number>`(select coalesce(sum(e.amount_minor), 0) from ${expenses} e where e.group_id = ${groups.id} and e.deleted_at is null and e.type = 'expense')`.mapWith(
            Number,
          ),
      })
      .from(groups)
      .innerJoin(creator, eq(creator.id, groups.createdBy))
      .orderBy(desc(groups.createdAt));
  }
}
