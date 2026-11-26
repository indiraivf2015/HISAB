import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Redirect,
  Render,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ActivityService } from '../activity/activity.service';
import { describeActivity } from '../activity/describe';
import { AdminGuard } from '../auth/guards';
import { Me } from '../common/decorators';
import { flash } from '../common/flash';
import type { CurrentUser } from '../common/request';
import { isUuid } from '../common/uuid';
import type { User } from '../db/schema';
import { GroupsService } from '../groups/groups.service';
import { checkPassword, generateTempPassword } from './passwords';
import { CreateUserDto, ResetPasswordDto } from './users.dto';
import { normaliseEmail, UsersService } from './users.service';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly users: UsersService,
    private readonly groups: GroupsService,
    private readonly activity: ActivityService,
  ) {}

  private async load(id: string): Promise<User> {
    const user = isUuid(id) ? await this.users.findById(id) : undefined;
    if (!user) throw new NotFoundException();
    return user;
  }

  @Get()
  @Redirect('/admin/users', 303)
  root() {}

  @Get('users')
  @Render('admin/users')
  async list(@Me() me: CurrentUser) {
    const all = await this.users.list();
    return {
      title: 'People',
      nav: 'admin',
      tab: 'users',
      users: all.map((u) => ({ ...u, isMe: u.id === me.id })),
      activeCount: all.filter((u) => u.isActive).length,
    };
  }

  @Get('users/new')
  @Render('admin/user-new')
  newUser() {
    return {
      title: 'Add a person',
      nav: 'admin',
      tab: 'users',
      values: { role: 'member', password: generateTempPassword() },
    };
  }

  @Post('users')
  async create(
    @Me() me: CurrentUser,
    @Body() body: CreateUserDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const values = {
      name: body.name.trim(),
      email: normaliseEmail(body.email),
      role: body.role,
      password: body.password,
    };
    const errors: Record<string, string> = {};
    if (!values.name) errors.name = 'Enter their name';
    else if (values.name.length > 100) errors.name = 'Keep it under 100 characters';
    if (!EMAIL.test(values.email)) errors.email = 'Enter a valid email address';
    else if (await this.users.findByEmail(values.email))
      errors.email = 'Someone already has this email';
    if (values.role !== 'admin' && values.role !== 'member') errors.role = 'Pick a role';
    const weak = checkPassword(values.password);
    if (weak) errors.password = weak;

    if (Object.keys(errors).length) {
      res.status(422).render('admin/user-new', {
        title: 'Add a person',
        nav: 'admin',
        tab: 'users',
        values,
        errors,
      });
      return;
    }
    const user = await this.users.create(
      {
        name: values.name,
        email: values.email,
        role: values.role as 'admin' | 'member',
        password: values.password,
      },
      me.id,
    );
    flash(
      req,
      'success',
      `${user.name} can now log in as ${user.email} with the temporary password ${values.password}. They’ll be asked to choose their own.`,
    );
    res.redirect(303, '/admin/users');
  }

  @Get('users/:id/deactivate')
  @Render('admin/deactivate')
  async confirmDeactivate(@Param('id') id: string) {
    const user = await this.load(id);
    return { title: `Deactivate ${user.name}`, nav: 'admin', tab: 'users', user };
  }

  @Post('users/:id/deactivate')
  async deactivate(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.load(id);
    if (user.id === me.id) {
      flash(req, 'error', 'You can’t deactivate your own account.');
    } else if (user.role === 'admin' && user.isActive && (await this.users.countAdmins()) <= 1) {
      flash(req, 'error', 'That’s the last active admin. Make someone else an admin first.');
    } else if (user.isActive) {
      await this.users.setActive(user, false, me.id);
      flash(
        req,
        'success',
        `${user.name} is deactivated and has been logged out. Their history stays as it is.`,
      );
    }
    res.redirect(303, '/admin/users');
  }

  @Post('users/:id/reactivate')
  async reactivate(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.load(id);
    if (!user.isActive) {
      await this.users.setActive(user, true, me.id);
      flash(req, 'success', `${user.name} can log in again.`);
    }
    res.redirect(303, '/admin/users');
  }

  @Get('users/:id/reset-password')
  @Render('admin/reset-password')
  async confirmReset(@Param('id') id: string) {
    const user = await this.load(id);
    return {
      title: `Reset password for ${user.name}`,
      nav: 'admin',
      tab: 'users',
      user,
      password: generateTempPassword(),
    };
  }

  @Post('users/:id/reset-password')
  async reset(
    @Me() me: CurrentUser,
    @Param('id') id: string,
    @Body() body: ResetPasswordDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.load(id);
    const weak = checkPassword(body.password);
    if (weak) {
      res.status(422).render('admin/reset-password', {
        title: `Reset password for ${user.name}`,
        nav: 'admin',
        tab: 'users',
        user,
        password: body.password,
        error: weak,
      });
      return;
    }
    await this.users.resetPassword(user, body.password, me.id);
    flash(
      req,
      'success',
      `New temporary password for ${user.name}: ${body.password}. They’ll have to change it when they log in.`,
    );
    res.redirect(303, '/admin/users');
  }

  @Get('groups')
  @Render('admin/groups')
  async allGroups() {
    return {
      title: 'All groups',
      nav: 'admin',
      tab: 'groups',
      groups: await this.groups.adminOverview(),
    };
  }

  @Get('activity')
  @Render('activity/index')
  async allActivity(@Me() me: CurrentUser) {
    const rows = await this.activity.all();
    return {
      title: 'System activity',
      nav: 'admin',
      tab: 'activity',
      adminTabs: true,
      heading: 'System activity',
      intro: 'The last 200 things anyone did, including account changes.',
      items: rows.map((r) => describeActivity(r, me.id)),
    };
  }
}
