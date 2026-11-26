import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { ALLOW_PENDING_PASSWORD, IS_PUBLIC } from '../common/decorators';
import { RedirectException } from '../common/redirect.exception';
import { isUuid } from '../common/uuid';
import { GroupsService } from '../groups/groups.service';
import { ExpensesService } from '../expenses/expenses.service';

/** Global: everything needs a logged-in, active user unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    if (!req.user) {
      const next =
        req.method === 'GET' && req.originalUrl !== '/'
          ? `?next=${encodeURIComponent(req.originalUrl)}`
          : '';
      throw new RedirectException(`/login${next}`);
    }
    if (
      req.user.mustChangePassword &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_PASSWORD, targets)
    ) {
      const next =
        req.method === 'GET' && req.originalUrl !== '/'
          ? `?next=${encodeURIComponent(req.originalUrl)}`
          : '';
      throw new RedirectException(`/change-password${next}`);
    }
    return true;
  }
}

@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.user?.role !== 'admin') throw new ForbiddenException();
    return true;
  }
}

/** The current user must be an active member of the group in `:id`. */
@Injectable()
export class GroupMemberGuard implements CanActivate {
  constructor(private readonly groups: GroupsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const groupId = req.params.id;
    if (!isUuid(groupId)) throw new NotFoundException();
    if (!(await this.groups.exists(groupId))) throw new NotFoundException();
    if (!req.user || !(await this.groups.isMember(groupId, req.user.id)))
      throw new ForbiddenException();
    return true;
  }
}

/** The current user must be an active member of the group that owns the expense in `:id`. */
@Injectable()
export class ExpenseMemberGuard implements CanActivate {
  constructor(
    private readonly expenses: ExpensesService,
    private readonly groups: GroupsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const expenseId = req.params.id;
    if (!isUuid(expenseId)) throw new NotFoundException();
    const groupId = await this.expenses.groupIdOf(expenseId);
    if (!groupId) throw new NotFoundException();
    if (!req.user || !(await this.groups.isMember(groupId, req.user.id)))
      throw new ForbiddenException();
    return true;
  }
}

/** Login throttling keyed on IP + email, so one person mistyping doesn't lock out a shared IP. */
@Injectable()
export class LoginThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(req: Record<string, unknown>): Promise<string> {
    const body = req.body as { email?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    return Promise.resolve(`${String(req.ip)}|${email}`);
  }
}
