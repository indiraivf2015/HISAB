import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { ActivityService } from '../activity/activity.service';
import { Db, InjectDb } from '../db/db.module';
import { comments, Expense, users } from '../db/schema';

export const MAX_COMMENT = 1000;

@Injectable()
export class CommentsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly activity: ActivityService,
  ) {}

  list(expenseId: string) {
    return this.db
      .select({
        id: comments.id,
        body: comments.body,
        createdAt: comments.createdAt,
        userId: users.id,
        name: users.name,
      })
      .from(comments)
      .innerJoin(users, eq(users.id, comments.userId))
      .where(and(eq(comments.expenseId, expenseId), isNull(comments.deletedAt)))
      .orderBy(asc(comments.createdAt));
  }

  async add(expense: Expense, userId: string, body: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(comments).values({ expenseId: expense.id, userId, body });
      await this.activity.log(tx, {
        actorId: userId,
        action: 'comment_added',
        groupId: expense.groupId,
        expenseId: expense.id,
        details: {
          description: expense.description,
          excerpt: body.length > 80 ? `${body.slice(0, 79)}…` : body,
        },
      });
    });
  }
}
