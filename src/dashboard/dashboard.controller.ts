import { Controller, Get, Render } from '@nestjs/common';
import { ActivityService } from '../activity/activity.service';
import { describeActivity } from '../activity/describe';
import { Me } from '../common/decorators';
import type { CurrentUser } from '../common/request';
import { BalancesService } from '../groups/balances.service';
import { GroupsService } from '../groups/groups.service';
import { netSummary, personLine } from '../groups/present';
import { balancesFor, netBalances, Transfer } from '../ledger';

@Controller()
export class DashboardController {
  constructor(
    private readonly groups: GroupsService,
    private readonly balances: BalancesService,
    private readonly activity: ActivityService,
  ) {}

  /**
   * Per-person balances are built from each group's own debts (simplified or not, as that group
   * is set), so the dashboard always agrees with what the group pages say.
   */
  @Get()
  @Render('dashboard/index')
  async index(@Me() me: CurrentUser) {
    const mine = await this.groups.listForUser(me.id);
    const ids = mine.map((g) => g.id);
    const [ledgers, memberNames] = await Promise.all([
      this.balances.ledgers(ids),
      this.groups.memberNames(ids),
    ]);

    const allDebts: Transfer[] = [];
    const groupRows = mine.map((g) => {
      const ledger = ledgers.get(g.id) ?? [];
      allDebts.push(...this.balances.debts(g, ledger));
      const names = memberNames.get(g.id) ?? [];
      return {
        ...g,
        faces: names.slice(0, 4),
        moreFaces: Math.max(0, names.length - 4),
        balance: netSummary(netBalances(ledger).get(me.id) ?? 0, 'You'),
      };
    });

    const perPerson = balancesFor(me.id, allDebts);
    const names = await this.groups.names([...perPerson.keys()]);
    const people = [...perPerson]
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .map(([uid, amount]) => personLine(names.get(uid) ?? 'Someone', amount));

    const owe = people.filter((p) => p.tone === 'neg').reduce((s, p) => s + p.amountMinor, 0);
    const owed = people.filter((p) => p.tone === 'pos').reduce((s, p) => s + p.amountMinor, 0);
    const recent = (await this.activity.forUser(me.id, 8)).map((r) => describeActivity(r, me.id));

    return {
      title: 'Home',
      nav: 'home',
      firstName: me.name.split(/\s+/)[0],
      owe,
      owed,
      net: netSummary(owed - owe, 'You'),
      people,
      groups: groupRows,
      recent,
    };
  }
}
