import { Body, Controller, Get, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ensureCsrfToken } from '../common/csrf';
import { AllowPendingPassword, Me, Public } from '../common/decorators';
import { flash } from '../common/flash';
import type { CurrentUser } from '../common/request';
import { checkPassword, verifyPassword } from '../users/passwords';
import { UsersService } from '../users/users.service';
import { ChangePasswordDto, LoginDto } from './auth.dto';
import { AuthService } from './auth.service';
import { LoginThrottlerGuard } from './guards';

/** Only same-site paths, never "//evil.com" or absolute URLs. */
function safeNext(next: unknown): string {
  return typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : '/';
}

const asError = (err: unknown) => (err instanceof Error ? err : new Error(String(err)));
const regenerate = (req: Request) =>
  new Promise<void>((resolve, reject) =>
    req.session.regenerate((err) => (err ? reject(asError(err)) : resolve())),
  );
const save = (req: Request) =>
  new Promise<void>((resolve, reject) =>
    req.session.save((err) => (err ? reject(asError(err)) : resolve())),
  );

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly users: UsersService,
  ) {}

  @Public()
  @Get('login')
  login(@Req() req: Request, @Res() res: Response, @Query('next') next?: string) {
    if (req.user) return res.redirect(303, safeNext(next));
    const target = safeNext(next);
    res.render('auth/login', {
      title: 'Log in',
      bare: true,
      next: target,
      invited: target.startsWith('/join/'),
    });
  }

  @Public()
  @Post('login')
  @UseGuards(LoginThrottlerGuard)
  async doLogin(@Body() body: LoginDto, @Req() req: Request, @Res() res: Response) {
    const user = await this.auth.verify(body.email, body.password);
    if (!user) {
      res.status(401).render('auth/login', {
        title: 'Log in',
        bare: true,
        email: body.email,
        next: safeNext(body.next),
        invited: safeNext(body.next).startsWith('/join/'),
        error: 'Invalid email or password',
      });
      return;
    }
    // New session id on login to rule out session fixation.
    await regenerate(req);
    req.session.userId = user.id;
    ensureCsrfToken(req);
    await save(req);
    await this.users.touchLogin(user.id);
    const next = safeNext(body.next);
    // Carry the destination through a forced password change (e.g. a group share link).
    res.redirect(
      303,
      user.mustChangePassword
        ? `/change-password${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`
        : next,
    );
  }

  @Public()
  @Post('logout')
  logout(@Req() req: Request, @Res() res: Response) {
    req.session.destroy(() => {
      res.clearCookie('hisaab.sid');
      res.redirect(303, '/login');
    });
  }

  @AllowPendingPassword()
  @Get('change-password')
  changePassword(@Me() me: CurrentUser, @Res() res: Response, @Query('next') next?: string) {
    res.render('auth/change-password', {
      title: 'Change password',
      forced: me.mustChangePassword,
      bare: me.mustChangePassword,
      next: safeNext(next),
    });
  }

  @AllowPendingPassword()
  @Post('change-password')
  async doChangePassword(
    @Me() me: CurrentUser,
    @Body() body: ChangePasswordDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const errors: Record<string, string> = {};
    const user = await this.users.findById(me.id);
    if (!user || !(await verifyPassword(user.passwordHash, body.current))) {
      errors.current = 'That isn’t your current password';
    }
    const weak = checkPassword(body.password);
    if (weak) errors.password = weak;
    else if (body.password === body.current)
      errors.password = 'Pick something different from the current one';
    if (!errors.password && body.password !== body.confirm)
      errors.confirm = 'The two passwords don’t match';

    if (Object.keys(errors).length) {
      res.status(422).render('auth/change-password', {
        title: 'Change password',
        forced: me.mustChangePassword,
        bare: me.mustChangePassword,
        next: safeNext(body.next),
        errors,
      });
      return;
    }
    await this.users.changeOwnPassword(me.id, body.password);
    flash(req, 'success', 'Password changed.');
    res.redirect(303, safeNext(body.next));
  }
}
