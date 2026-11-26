import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Render,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ActivityService } from '../activity/activity.service';
import { describeActivity } from '../activity/describe';
import { ExpenseMemberGuard, GroupMemberGuard } from '../auth/guards';
import { Me } from '../common/decorators';
import { flash } from '../common/flash';
import type { CurrentUser } from '../common/request';
import type { Expense, Group } from '../db/schema';
import { GroupsService } from '../groups/groups.service';
import { formatPlain, netBalances } from '../ledger';
import {
  blankForm,
  categoryOptions,
  ExpenseFormView,
  FormMember,
  formFromExpense,
  METHODS,
  parseExpenseForm,
} from './expense-form';
import { CommentsService } from '../comments/comments.service';
import { ExpenseFormDto } from './expenses.dto';
import { ExpensesService, SplitWithName } from './expenses.service';

const METHOD_LABEL: Record<string, string> = {
  equal: 'Split equally',
  exact: 'Split by exact amounts',
  percent: 'Split by percentages',
  shares: 'Split by shares',
};

/** Neutralise spreadsheet formulas and quote when needed. */
function csvText(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

@Controller()
export class ExpensesController {
  constructor(
    private readonly expenses: ExpensesService,
    private readonly groups: GroupsService,
    private readonly activity: ActivityService,
    private readonly commentsService: CommentsService,
  ) {}

  private async group(id: string): Promise<Group> {
    const g = await this.groups.get(id);
    if (!g) throw new NotFoundException();
    return g;
  }

  private async expense(id: string): Promise<Expense> {
    const e = await this.expenses.get(id);
    if (!e) throw new NotFoundException();
    return e;
  }

  /** Current members, plus anyone already on this expense who has since left the group. */
  private async formMembers(groupId: string, splits: SplitWithName[] = []): Promise<FormMember[]> {
    const members: FormMember[] = (await this.groups.members(groupId)).map((m) => ({
      id: m.id,
      name: m.name,
    }));
    for (const s of splits) {
      if (!members.some((m) => m.id === s.userId))
        members.push({ id: s.userId, name: s.name, former: true });
    }
    return members;
  }

  private renderForm(
    res: Response,
    status: number,
    group: Group,
    view: ExpenseFormView,
    expense?: Expense,
  ) {
    res.status(status).render('expenses/form', {
      title: expense ? `Edit “${expense.description}”` : 'Add an expense',
      nav: 'groups',
      group,
      expense,
      action: expense ? `/expenses/${expense.id}` : `/groups/${group.id}/expenses`,
      cancelHref: expense ? `/expenses/${expense.id}` : `/groups/${group.id}`,
      ...view,
      multiple: view.values.payer === 'multiple',
      categories: categoryOptions(view.values.category),
      methods: METHODS.map((m) => ({ ...m, checked: m.value === view.values.method })),
      hasErrors: Object.keys(view.errors).length > 0,
    });
  }

  @Get('groups/:id/expenses/new')
  @UseGuards(GroupMemberGuard)
  async newExpense(@Me() me: CurrentUser, @Param('id') id: string, @Res() res: Response) {
    const group = await this.group(id);
    this.renderForm(res, 200, group, blankForm(await this.formMembers(id), me.id));
  }

  @Post('groups/:id/expenses')
  @UseGuards(GroupMemberGuard)
  async create(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Body() body: ExpenseFormDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const group = await this.group(id);
    const { view, input } = parseExpenseForm(body, await this.formMembers(id), me.id);
    if (!input) return this.renderForm(res, 422, group, view);
    const expense = await this.expenses.create(id, me.id, input);
    flash(req, 'success', `Added “${expense.description}”.`);
    res.redirect(303, `/groups/${id}`);
  }

  @Get('expenses/:id')
  @UseGuards(ExpenseMemberGuard)
  @Render('expenses/show')
  async show(@Me() me: CurrentUser, @Param('id') id: string) {
    const expense = await this.expense(id);
    const [group, splits, comments, history] = await Promise.all([
      this.group(expense.groupId),
      this.expenses.splits([id]),
      this.commentsService.list(id),
      this.activity.forExpense(id),
    ]);
    const who = (s: SplitWithName) => (s.userId === me.id ? 'You' : s.name);
    const isPayment = expense.type === 'payment';
    const receiver = splits.find((s) => s.owedMinor > 0);

    return {
      title: isPayment ? 'Payment' : expense.description,
      nav: 'groups',
      group,
      expense,
      isPayment,
      deleted: !!expense.deletedAt,
      method: METHOD_LABEL[expense.splitMethod],
      paymentLine:
        isPayment && receiver
          ? `${who(splits.find((s) => s.paidMinor > 0) ?? receiver)} paid ${receiver.userId === me.id ? 'you' : receiver.name}`
          : null,
      paid: splits
        .filter((s) => s.paidMinor > 0)
        .map((s) => ({
          text: `${who(s)} paid`,
          amountMinor: s.paidMinor,
          isMe: s.userId === me.id,
          name: s.name,
        })),
      owed: splits
        .filter((s) => s.owedMinor > 0 || s.splitValue !== null)
        .map((s) => ({
          text: `${who(s)} ${s.userId === me.id ? 'owe' : 'owes'}`,
          amountMinor: s.owedMinor,
          isMe: s.userId === me.id,
          name: s.name,
          detail:
            expense.splitMethod === 'percent' && s.splitValue
              ? `${Number(s.splitValue)}%`
              : expense.splitMethod === 'shares' && s.splitValue
                ? `${Number(s.splitValue)} ${Number(s.splitValue) === 1 ? 'share' : 'shares'}`
                : null,
        })),
      comments: comments.map((c) => ({ ...c, isMe: c.userId === me.id })),
      history: history.map((h) => describeActivity(h, me.id)),
    };
  }

  @Get('expenses/:id/edit')
  @UseGuards(ExpenseMemberGuard)
  async edit(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const expense = await this.expense(id);
    if (expense.type === 'payment' || expense.deletedAt) {
      flash(
        req,
        'error',
        expense.deletedAt
          ? 'Restore this expense before editing it.'
          : 'Payments can’t be edited. Delete it and record it again.',
      );
      return res.redirect(303, `/expenses/${id}`);
    }
    const splits = await this.expenses.splits([id]);
    const group = await this.group(expense.groupId);
    this.renderForm(
      res,
      200,
      group,
      formFromExpense(expense, splits, await this.formMembers(group.id, splits), me.id),
      expense,
    );
  }

  @Post('expenses/:id')
  @UseGuards(ExpenseMemberGuard)
  async update(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Body() body: ExpenseFormDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const expense = await this.expense(id);
    if (expense.type === 'payment' || expense.deletedAt)
      return res.redirect(303, `/expenses/${id}`);
    const group = await this.group(expense.groupId);
    const splits = await this.expenses.splits([id]);
    const { view, input } = parseExpenseForm(body, await this.formMembers(group.id, splits), me.id);
    if (!input) return this.renderForm(res, 422, group, view, expense);
    await this.expenses.update(expense, me.id, input);
    flash(req, 'success', 'Saved your changes.');
    res.redirect(303, `/expenses/${id}`);
  }

  @Get('expenses/:id/delete')
  @UseGuards(ExpenseMemberGuard)
  @Render('expenses/delete')
  async confirmDelete(@Param('id') id: string) {
    const expense = await this.expense(id);
    return {
      title: 'Delete expense',
      nav: 'groups',
      expense,
      isPayment: expense.type === 'payment',
    };
  }

  @Post('expenses/:id/delete')
  @UseGuards(ExpenseMemberGuard)
  async remove(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const expense = await this.expense(id);
    if (!expense.deletedAt) {
      await this.expenses.setDeleted(expense, me.id, true);
      flash(req, 'success', `Deleted “${expense.description}”. You can restore it from its page.`);
    }
    res.redirect(303, `/groups/${expense.groupId}`);
  }

  @Post('expenses/:id/restore')
  @UseGuards(ExpenseMemberGuard)
  async restore(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const expense = await this.expense(id);
    if (expense.deletedAt) {
      await this.expenses.setDeleted(expense, me.id, false);
      flash(req, 'success', `Restored “${expense.description}”.`);
    }
    res.redirect(303, `/expenses/${id}`);
  }

  @Get('groups/:id/export.csv')
  @UseGuards(GroupMemberGuard)
  async exportCsv(@Param('id') id: string, @Res() res: Response) {
    const group = await this.group(id);
    const list = (await this.expenses.list(id, {})).reverse(); // oldest first, like a ledger
    const members = await this.groups.members(id);
    const people = new Map(members.map((m) => [m.id, m.name]));
    for (const { splits } of list)
      for (const s of splits) if (!people.has(s.userId)) people.set(s.userId, s.name);
    const columns = [...people].sort((a, b) => a[1].localeCompare(b[1]));

    const header = [
      'Date',
      'Description',
      'Category',
      'Type',
      'Cost',
      'Currency',
      ...columns.map(([, n]) => n),
    ];
    const lines = [header.map(csvText).join(',')];
    for (const { expense, splits } of list) {
      const net = new Map(splits.map((s) => [s.userId, s.paidMinor - s.owedMinor]));
      lines.push(
        [
          expense.expenseDate,
          csvText(expense.description),
          csvText(expense.category),
          expense.type === 'payment' ? 'Payment' : 'Expense',
          formatPlain(expense.amountMinor),
          expense.currency,
          ...columns.map(([uid]) => formatPlain(net.get(uid) ?? 0)),
        ].join(','),
      );
    }
    const totals = netBalances(
      list.map(({ expense, splits }) => ({ id: expense.id, deletedAt: null, splits })),
    );
    lines.push('');
    lines.push(
      [
        '',
        'Total balance',
        '',
        '',
        '',
        group.defaultCurrency,
        ...columns.map(([uid]) => formatPlain(totals.get(uid) ?? 0)),
      ].join(','),
    );

    const filename = `${
      group.name
        .replace(/[^a-z0-9]+/gi, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase() || 'group'
    }-expenses.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(`${String.fromCharCode(0xfeff)}${lines.join('\r\n')}\r\n`);
  }
}
