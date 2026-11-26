import { Controller, Get, Render } from '@nestjs/common';
import { Me } from '../common/decorators';
import type { CurrentUser } from '../common/request';
import { ActivityService } from './activity.service';
import { describeActivity } from './describe';

@Controller('activity')
export class ActivityController {
  constructor(private readonly activity: ActivityService) {}

  @Get()
  @Render('activity/index')
  async index(@Me() me: CurrentUser) {
    const rows = await this.activity.forUser(me.id);
    return {
      title: 'Activity',
      nav: 'activity',
      heading: 'Activity',
      intro: 'Everything that happened in your groups, newest first.',
      items: rows.map((r) => describeActivity(r, me.id)),
    };
  }
}
