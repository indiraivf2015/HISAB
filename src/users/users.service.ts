import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { ActivityService } from '../activity/activity.service';
import { Db, InjectDb } from '../db/db.module';
import { session, User, UserRole, users } from '../db/schema';
import { hashPassword } from './passwords';

export interface NewUser {
  name: string;
  email: string;
  role: UserRole;
  password: string;
}

export const normaliseEmail = (email: string) => email.trim().toLowerCase();

@Injectable()
export class UsersService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly activity: ActivityService,
  ) {}

  async findById(id: string): Promise<User | undefined> {
    const [u] = await this.db.select().from(users).where(eq(users.id, id));
    return u;
  }

  async findByEmail(email: string): Promise<User | undefined> {
    const [u] = await this.db
      .select()
      .from(users)
      .where(eq(users.email, normaliseEmail(email)));
    return u;
  }

  list(): Promise<User[]> {
    return this.db.select().from(users).orderBy(asc(users.name));
  }

  listActive(): Promise<Pick<User, 'id' | 'name' | 'email'>[]> {
    return this.db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.isActive, true))
      .orderBy(asc(users.name));
  }

  async create(input: NewUser, actorId: string): Promise<User> {
    const passwordHash = await hashPassword(input.password);
    return this.db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({
          name: input.name.trim(),
          email: normaliseEmail(input.email),
          role: input.role,
          passwordHash,
          mustChangePassword: true,
        })
        .returning();
      await this.activity.log(tx, {
        actorId,
        action: 'user_created',
        details: { userId: user.id, name: user.name, email: user.email, role: user.role },
      });
      return user;
    });
  }

  async setActive(user: User, active: boolean, actorId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ isActive: active, updatedAt: new Date() })
        .where(eq(users.id, user.id));
      if (!active) await tx.delete(session).where(sql`${session.sess}->>'userId' = ${user.id}`);
      await this.activity.log(tx, {
        actorId,
        action: active ? 'user_reactivated' : 'user_deactivated',
        details: { userId: user.id, name: user.name },
      });
    });
  }

  async resetPassword(user: User, password: string, actorId: string): Promise<void> {
    const passwordHash = await hashPassword(password);
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash, mustChangePassword: true, updatedAt: new Date() })
        .where(eq(users.id, user.id));
      await tx.delete(session).where(sql`${session.sess}->>'userId' = ${user.id}`);
      await this.activity.log(tx, {
        actorId,
        action: 'password_reset',
        details: { userId: user.id, name: user.name },
      });
    });
  }

  async changeOwnPassword(userId: string, password: string): Promise<void> {
    const passwordHash = await hashPassword(password);
    await this.db
      .update(users)
      .set({ passwordHash, mustChangePassword: false, updatedAt: new Date() })
      .where(eq(users.id, userId));
  }

  async touchLogin(userId: string): Promise<void> {
    await this.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
  }

  async countAdmins(): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.isActive, true)));
    return row?.n ?? 0;
  }
}
