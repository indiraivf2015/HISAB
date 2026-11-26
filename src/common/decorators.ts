import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { CurrentUser } from './request';

export const IS_PUBLIC = 'hisaab:public';
export const ALLOW_PENDING_PASSWORD = 'hisaab:allow-pending-password';

/** Route needs no login. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Route stays reachable while the user still has to change their temporary password. */
export const AllowPendingPassword = () => SetMetadata(ALLOW_PENDING_PASSWORD, true);

/** The logged-in user. Only use on routes behind AuthGuard. */
export const Me = createParamDecorator((_: unknown, ctx: ExecutionContext): CurrentUser => {
  const user = ctx.switchToHttp().getRequest<Request>().user;
  if (!user) throw new Error('@Me() used on a route without a logged-in user');
  return user;
});
