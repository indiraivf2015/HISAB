import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { GroupMemberGuard } from '../auth/guards';
import { Me } from '../common/decorators';
import { checkExpenseDate, todayISO } from '../common/dates';
import { flash } from '../common/flash';
import type { CurrentUser } from '../common/request';
import type { Group } from '../db/schema';
import { PaymentDto } from '../expenses/expenses.dto';
import { ExpensesService } from '../expenses/expenses.service';
import { BalancesService } from '../groups/balances.service';
import { GroupsService, Member } from '../groups/groups.service';
import { debtLine } from '../groups/present';
import { formatMoney, formatPlain, parseMoney } from '../ledger';

interface SettleValues {
  from: string;
  to: string;
  amount: string;
  date: string;
  notes: string;
}

@Controller('groups/:id/settle')
@UseGuards(GroupMemberGuard)
export class SettlementsController {
  constructor(
    private readonly groups: GroupsService,
    private readonly balances: BalancesService,
    private readonly expenses: ExpensesService,
  ) {}

  private async render(
    res: Response,
    status: number,
    me: CurrentUser,
    group: Group,
    members: Member[],
    values: SettleValues,
    errors: Record<string, string> = {},
  ) {
    const { debts } = await this.balances.groupState(group);
    const names = new Map(members.map((m) => [m.id, m.name]));
    const label = (m: Member) => (m.id === me.id ? `${m.name} (you)` : m.name);
    res.status(status).render('groups/settle', {
      title: `Settle up · ${group.name}`,
      nav: 'groups',
      group,
      values,
      errors,
      suggestions: debts.map((t) => debtLine(t, me.id, names, group.id)),
      fromOptions: members.map((m) => ({
        id: m.id,
        label: label(m),
        selected: m.id === values.from,
      })),
      toOptions: members.map((m) => ({ id: m.id, label: label(m), selected: m.id === values.to })),
    });
  }

  @Get()
  async form(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Res() res: Response,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('amount') amount?: string,
  ) {
    const group = await this.groups.get(id);
    if (!group) throw new NotFoundException();
    const members = await this.groups.members(id);
    const ids = new Set(members.map((m) => m.id));

    let values: SettleValues = { from: '', to: '', amount: '', date: todayISO(), notes: '' };
    if (from && to && ids.has(from) && ids.has(to)) {
      values = { ...values, from, to, amount: parseMoney(amount).ok ? (amount ?? '') : '' };
    } else {
      // Default to the first thing the viewer owes, then anything at all, then a blank pair.
      const { debts } = await this.balances.groupState(group);
      const pick =
        debts.find((t) => t.from === me.id) ?? debts.find((t) => t.to === me.id) ?? debts[0];
      if (pick)
        values = { ...values, from: pick.from, to: pick.to, amount: formatPlain(pick.amountMinor) };
      else values = { ...values, from: me.id, to: members.find((m) => m.id !== me.id)?.id ?? '' };
    }
    await this.render(res, 200, me, group, members, values);
  }

  @Post()
  async record(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Body() body: PaymentDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const group = await this.groups.get(id);
    if (!group) throw new NotFoundException();
    const members = await this.groups.members(id);
    const ids = new Set(members.map((m) => m.id));
    const values: SettleValues = {
      from: body.from,
      to: body.to,
      amount: body.amount.trim(),
      date: body.date.trim(),
      notes: (body.notes ?? '').trim(),
    };

    const errors: Record<string, string> = {};
    if (!ids.has(values.from)) errors.from = 'Pick who paid';
    if (!ids.has(values.to)) errors.to = 'Pick who received it';
    if (!errors.from && !errors.to && values.from === values.to)
      errors.to = 'Pick two different people';
    const amount = parseMoney(values.amount);
    if (!amount.ok) errors.amount = amount.error;
    else if (amount.value === 0) errors.amount = 'Amount must be more than ₹0.00';
    const dateErr = checkExpenseDate(values.date);
    if (dateErr) errors.date = dateErr;
    if (values.notes.length > 1000) errors.notes = 'Notes can be up to 1000 characters';

    if (Object.keys(errors).length || !amount.ok) {
      await this.render(res, 422, me, group, members, values, errors);
      return;
    }

    const names = new Map(members.map((m) => [m.id, m.name]));
    await this.expenses.recordPayment(
      id,
      me.id,
      {
        fromId: values.from,
        toId: values.to,
        amountMinor: amount.value,
        date: values.date,
        notes: values.notes || null,
      },
      names,
    );
    const who = (uid: string) => (uid === me.id ? 'you' : (names.get(uid) ?? ''));
    const sentence = `${who(values.from)} paid ${who(values.to)} ${formatMoney(amount.value)}`;
    flash(req, 'success', `Recorded: ${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`);
    res.redirect(303, `/groups/${id}`);
  }
}
