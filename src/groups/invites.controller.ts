import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { GroupMemberGuard } from '../auth/guards';
import { Me } from '../common/decorators';
import { flash } from '../common/flash';
import type { CurrentUser } from '../common/request';
import { GroupsService } from './groups.service';

/**
 * Share links. A link only lets an *existing* account join a group: whoever opens it still has to
 * log in with an account an admin created. There is no sign-up behind it.
 */
@Controller()
export class InvitesController {
  constructor(private readonly groups: GroupsService) {}

  @Get('join/:token')
  async show(
    @Me() me: CurrentUser,
    @Param('token') token: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const group = await this.groups.findByInvite(token);
    if (!group) {
      res.status(404).render('groups/join-invalid', { title: 'Link expired' });
      return;
    }
    if (await this.groups.isMember(group.id, me.id)) {
      flash(req, 'success', `You’re already in ${group.name}.`);
      return res.redirect(303, `/groups/${group.id}`);
    }
    const members = await this.groups.members(group.id);
    res.render('groups/join', {
      title: `Join ${group.name}`,
      group,
      token,
      members: members.slice(0, 8),
      more: Math.max(0, members.length - 8),
      memberCount: members.length,
    });
  }

  @Post('join/:token')
  async join(
    @Me() me: CurrentUser,
    @Param('token') token: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const group = await this.groups.findByInvite(token);
    if (!group) throw new NotFoundException();
    const err = await this.groups.addMember(group.id, me.id, me.id, 'link');
    if (err && !err.includes('already')) flash(req, 'error', err);
    else flash(req, 'success', `Welcome to ${group.name}.`);
    res.redirect(303, `/groups/${group.id}`);
  }

  @Post('groups/:id/invite/reset')
  @UseGuards(GroupMemberGuard)
  async reset(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    await this.groups.resetInvite(id);
    flash(req, 'success', 'New share link created. The old one no longer works.');
    res.redirect(303, `/groups/${id}#share`);
  }
}
