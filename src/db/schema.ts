import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  json,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const userRole = pgEnum('user_role', ['admin', 'member']);
export const expenseType = pgEnum('expense_type', ['expense', 'payment']);
export const splitMethod = pgEnum('split_method', ['equal', 'exact', 'percent', 'shares']);
export const activityAction = pgEnum('activity_action', [
  'user_created',
  'user_deactivated',
  'user_reactivated',
  'password_reset',
  'group_created',
  'member_added',
  'member_removed',
  'expense_added',
  'expense_edited',
  'expense_deleted',
  'expense_restored',
  'payment_added',
  'comment_added',
]);

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

/** Money columns hold integer paise. `number` mode is exact up to 2^53, far above our input cap. */
const minor = (name: string) => bigint(name, { mode: 'number' });

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: userRole('role').notNull().default('member'),
  isActive: boolean('is_active').notNull().default(true),
  mustChangePassword: boolean('must_change_password').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
});

export const groups = pgTable(
  'groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    simplifyDebts: boolean('simplify_debts').notNull().default(true),
    defaultCurrency: varchar('default_currency', { length: 3 }).notNull().default('INR'),
    /** Secret for the group's share link (/join/<token>). Rotating it kills old links. */
    inviteToken: text('invite_token').unique(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('groups_created_by_idx').on(t.createdBy)],
);

export const groupMembers = pgTable(
  'group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp('left_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.userId] }),
    index('group_members_user_idx').on(t.userId),
  ],
);

export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    type: expenseType('type').notNull().default('expense'),
    description: text('description').notNull(),
    amountMinor: minor('amount_minor').notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('INR'),
    category: text('category').notNull().default('General'),
    splitMethod: splitMethod('split_method').notNull().default('equal'),
    expenseDate: date('expense_date', { mode: 'string' }).notNull(),
    notes: text('notes'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    check('expenses_amount_positive', sql`${t.amountMinor} > 0`),
    index('expenses_group_date_idx').on(t.groupId, t.expenseDate.desc()),
    index('expenses_created_by_idx').on(t.createdBy),
    index('expenses_updated_by_idx').on(t.updatedBy),
  ],
);

export const expenseSplits = pgTable(
  'expense_splits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    expenseId: uuid('expense_id')
      .notNull()
      .references(() => expenses.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    paidMinor: minor('paid_minor').notNull().default(0),
    owedMinor: minor('owed_minor').notNull().default(0),
    /** The raw percent or share count the person typed, kept so the form can be re-edited. */
    splitValue: numeric('split_value', { precision: 12, scale: 2 }),
  },
  (t) => [
    unique('expense_splits_expense_user_uq').on(t.expenseId, t.userId),
    check('expense_splits_paid_nonneg', sql`${t.paidMinor} >= 0`),
    check('expense_splits_owed_nonneg', sql`${t.owedMinor} >= 0`),
    index('expense_splits_user_idx').on(t.userId),
  ],
);

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    expenseId: uuid('expense_id')
      .notNull()
      .references(() => expenses.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    body: text('body').notNull(),
    createdAt: createdAt(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('comments_expense_idx').on(t.expenseId, t.createdAt),
    index('comments_user_idx').on(t.userId),
  ],
);

export const activityLog = pgTable(
  'activity_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id),
    groupId: uuid('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    expenseId: uuid('expense_id').references(() => expenses.id, { onDelete: 'cascade' }),
    action: activityAction('action').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index('activity_group_created_idx').on(t.groupId, t.createdAt.desc()),
    index('activity_expense_idx').on(t.expenseId),
    index('activity_actor_idx').on(t.actorId),
    index('activity_created_idx').on(t.createdAt.desc()),
  ],
);

/** Table layout required by connect-pg-simple. */
export const session = pgTable(
  'session',
  {
    sid: varchar('sid').primaryKey(),
    sess: json('sess').notNull(),
    expire: timestamp('expire', { precision: 6 }).notNull(),
  },
  (t) => [index('IDX_session_expire').on(t.expire)],
);

export const usersRelations = relations(users, ({ many }) => ({
  memberships: many(groupMembers),
  splits: many(expenseSplits),
}));

export const groupsRelations = relations(groups, ({ one, many }) => ({
  creator: one(users, { fields: [groups.createdBy], references: [users.id] }),
  members: many(groupMembers),
  expenses: many(expenses),
}));

export const groupMembersRelations = relations(groupMembers, ({ one }) => ({
  group: one(groups, { fields: [groupMembers.groupId], references: [groups.id] }),
  user: one(users, { fields: [groupMembers.userId], references: [users.id] }),
}));

export const expensesRelations = relations(expenses, ({ one, many }) => ({
  group: one(groups, { fields: [expenses.groupId], references: [groups.id] }),
  creator: one(users, { fields: [expenses.createdBy], references: [users.id] }),
  splits: many(expenseSplits),
  comments: many(comments),
}));

export const expenseSplitsRelations = relations(expenseSplits, ({ one }) => ({
  expense: one(expenses, { fields: [expenseSplits.expenseId], references: [expenses.id] }),
  user: one(users, { fields: [expenseSplits.userId], references: [users.id] }),
}));

export const commentsRelations = relations(comments, ({ one }) => ({
  expense: one(expenses, { fields: [comments.expenseId], references: [expenses.id] }),
  user: one(users, { fields: [comments.userId], references: [users.id] }),
}));

export const activityLogRelations = relations(activityLog, ({ one }) => ({
  actor: one(users, { fields: [activityLog.actorId], references: [users.id] }),
  group: one(groups, { fields: [activityLog.groupId], references: [groups.id] }),
  expense: one(expenses, { fields: [activityLog.expenseId], references: [expenses.id] }),
}));

export type User = typeof users.$inferSelect;
export type Group = typeof groups.$inferSelect;
export type Expense = typeof expenses.$inferSelect;
export type ExpenseSplit = typeof expenseSplits.$inferSelect;
export type ActivityAction = (typeof activityAction.enumValues)[number];
export type SplitMethod = (typeof splitMethod.enumValues)[number];
export type UserRole = (typeof userRole.enumValues)[number];
