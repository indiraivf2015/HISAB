import { Module } from '@nestjs/common';
import { CommentsController } from '../comments/comments.controller';
import { CommentsService } from '../comments/comments.service';
import { DashboardController } from '../dashboard/dashboard.controller';
import { ExpensesController } from '../expenses/expenses.controller';
import { ExpensesService } from '../expenses/expenses.service';
import { SettlementsController } from '../settlements/settlements.controller';
import { BalancesService } from './balances.service';
import { GroupsController } from './groups.controller';
import { GroupsService } from './groups.service';
import { InvitesController } from './invites.controller';

/**
 * Groups, expenses, comments, settlements and the dashboard share one module: they all lean on
 * the same membership checks and balance calculations, and splitting them would only add
 * circular imports. The code still lives in its own folder per feature.
 */
@Module({
  controllers: [
    DashboardController,
    GroupsController,
    ExpensesController,
    CommentsController,
    SettlementsController,
    InvitesController,
  ],
  providers: [GroupsService, BalancesService, ExpensesService, CommentsService],
  exports: [GroupsService],
})
export class GroupsModule {}
