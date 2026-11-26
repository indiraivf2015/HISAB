import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Render,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { GroupMemberGuard } from '../auth/guards';
import { CATEGORIES } from '../common/categories';
import { Me } from '../common/decorators';
import { flash } from '../common/flash';
import type { CurrentUser } from '../common/request';
import { isUuid } from '../common/uuid';
import type { Group } from '../db/schema';
import { ExpenseFiltersDto } from '../expenses/expenses.dto';
import { ExpensesService } from '../expenses/expenses.service';
import { netBalances } from '../ledger';
import { BalancesService } from './balances.service';
import { AddMemberDto, CreateGroupDto, GroupSettingsDto } from './groups.dto';
import { GroupsService } from './groups.service';
import { byMonth, debtLine, expenseItem, netSummary } from './present';

@Controller('groups')
export class GroupsController {
  constructor(
    private readonly groups: GroupsService,
    private readonly balances: BalancesService,
    private readonly expenses: ExpensesService,
  ) {}

  private async load(id: string): Promise<Group> {
    const g = await this.groups.get(id);
    if (!g) throw new NotFoundException();
    return g;
  }

  @Get()
  @Render('groups/index')
  async index(@Me() me: CurrentUser) {
    const mine = await this.groups.listForUser(me.id);
    const ids = mine.map((g) => g.id);
    const [ledgers, memberNames] = await Promise.all([
      this.balances.ledgers(ids),
      this.groups.memberNames(ids),
    ]);
    return {
      title: 'Groups',
      nav: 'groups',
      groups: mine.map((g) => {
        const names = memberNames.get(g.id) ?? [];
        return {
          ...g,
          faces: names.slice(0, 4),
          moreFaces: Math.max(0, names.length - 4),
          balance: netSummary(netBalances(ledgers.get(g.id) ?? []).get(me.id) ?? 0, 'You'),
        };
      }),
    };
  }

  @Get('new')
  @Render('groups/new')
  async newGroup(@Me() me: CurrentUser) {
    const people = await this.groups.candidatesForNewGroup(me.id);
    return { title: 'New group', nav: 'groups', people, values: { name: '' } };
  }

  @Post()
  async create(
    @Me() me: CurrentUser,
    @Body() body: CreateGroupDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const name = body.name.trim();
    const memberIds = (body.members ?? []).filter(isUuid);
    if (!name || name.length > 80) {
      const people = (await this.groups.candidatesForNewGroup(me.id)).map((p) => ({
        ...p,
        checked: memberIds.includes(p.id),
      }));
      res.status(422).render('groups/new', {
        title: 'New group',
        nav: 'groups',
        people,
        values: { name },
        errors: { name: name ? 'Keep it under 80 characters' : 'Give the group a name' },
      });
      return;
    }
    const group = await this.groups.create(name, me.id, memberIds);
    flash(req, 'success', `Created “${group.name}”.`);
    res.redirect(303, `/groups/${group.id}`);
  }

  @Get(':id')
  @UseGuards(GroupMemberGuard)
  @Render('groups/show')
  async show(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Query() f: ExpenseFiltersDto,
    @Req() req: Request,
  ) {
    const group = await this.load(id);
    const token = await this.groups.inviteToken(id);
    const filters = {
      q: f.q?.trim() || undefined,
      category: f.category || undefined,
      from: f.from || undefined,
      to: f.to || undefined,
      includeDeleted: f.deleted === '1',
    };
    const [members, candidates, { nets, debts }, list] = await Promise.all([
      this.groups.members(id),
      this.groups.candidates(id),
      this.balances.groupState(group),
      this.expenses.list(id, filters),
    ]);

    const names = new Map(members.map((m) => [m.id, m.name]));
    const missing = [...nets.keys()].filter((uid) => !names.has(uid));
    for (const [uid, n] of await this.groups.names(missing)) names.set(uid, n);

    const lines = debts.map((t) => debtLine(t, me.id, names, id));
    const mine = lines.filter((l) => l.tone !== 'zero');
    const others = lines.filter((l) => l.tone === 'zero');
    const items = list.map(({ expense, splits }) => expenseItem(expense, splits, me.id));
    const filtered = !!(
      filters.q ||
      filters.category ||
      filters.from ||
      filters.to ||
      filters.includeDeleted
    );

    return {
      title: group.name,
      nav: 'groups',
      group,
      shareUrl: `${req.protocol}://${req.get('host')}/join/${token}`,
      me: netSummary(nets.get(me.id) ?? 0, 'You'),
      myLines: mine,
      otherLines: others,
      settled: lines.length === 0,
      members: members.map((m) => ({
        ...m,
        isMe: m.id === me.id,
        balance: netSummary(nets.get(m.id) ?? 0, m.id === me.id ? 'You' : m.name),
      })),
      candidates,
      months: byMonth(items),
      hasExpenses: items.length > 0,
      filtered,
      filters: { ...filters, deleted: filters.includeDeleted },
      categories: CATEGORIES.map((c) => ({ value: c, selected: c === filters.category })),
    };
  }

  @Post(':id/settings')
  @UseGuards(GroupMemberGuard)
  async settings(
    @Param('id') id: string,
    @Body() body: GroupSettingsDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const group = await this.load(id);
    const name = body.name.trim();
    if (!name || name.length > 80) {
      flash(
        req,
        'error',
        name ? 'Group names can be up to 80 characters.' : 'The group needs a name.',
      );
    } else {
      const simplify = body.simplify === '1';
      await this.groups.updateSettings(id, name, simplify);
      const changed =
        simplify !== group.simplifyDebts
          ? simplify
            ? 'Debts are now simplified.'
            : 'Showing debts per expense, without simplifying.'
          : 'Saved.';
      flash(req, 'success', changed);
    }
    res.redirect(303, `/groups/${id}`);
  }

  @Post(':id/members')
  @UseGuards(GroupMemberGuard)
  async addMember(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Body() body: AddMemberDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const err = isUuid(body.userId)
      ? await this.groups.addMember(id, body.userId, me.id)
      : 'Pick someone to add.';
    if (err) flash(req, 'error', err);
    else flash(req, 'success', 'Added to the group.');
    res.redirect(303, `/groups/${id}#members`);
  }

  @Get(':id/members/:userId/remove')
  @UseGuards(GroupMemberGuard)
  @Render('groups/remove-member')
  async confirmRemove(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Param('userId') userId: string,
  ) {
    const group = await this.load(id);
    const member = (await this.groups.members(id)).find((m) => m.id === userId);
    if (!member) throw new NotFoundException();
    const net = (await this.balances.groupNetBalances(id)).get(userId) ?? 0;
    return {
      title: `Remove ${member.name}`,
      nav: 'groups',
      group,
      member,
      isMe: member.id === me.id,
      blocked: net !== 0,
      balance: netSummary(net, member.id === me.id ? 'You' : member.name),
    };
  }

  @Post(':id/members/:userId/remove')
  @UseGuards(GroupMemberGuard)
  async removeMember(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Param('userId') userId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const err = isUuid(userId)
      ? await this.groups.removeMember(id, userId, me.id)
      : 'That person isn’t in this group.';
    if (err) {
      flash(req, 'error', err);
      res.redirect(303, `/groups/${id}#members`);
      return;
    }
    if (userId === me.id) {
      flash(req, 'success', 'You left the group.');
      res.redirect(303, '/');
      return;
    }
    flash(req, 'success', 'Removed from the group.');
    res.redirect(303, `/groups/${id}#members`);
  }
}
