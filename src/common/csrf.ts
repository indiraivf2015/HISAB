import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { randomBytes, timingSafeEqual } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * Synchronizer-token CSRF protection. Each session gets one random token; every form includes it
 * as a hidden `_csrf` field and every unsafe request must echo it back.
 */

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export class CsrfError extends ForbiddenException {
  constructor() {
    super('This form has expired. Go back, reload the page and try again.');
  }
}

export function ensureCsrfToken(req: Request): string {
  if (!req.session.csrfToken) req.session.csrfToken = randomBytes(32).toString('base64url');
  return req.session.csrfToken;
}

/** Express middleware: make the token available to every view. */
export function csrfTokenMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.locals.csrfToken = ensureCsrfToken(req);
  next();
}

function readToken(req: Request): string {
  const body: unknown = req.body;
  if (body && typeof body === 'object' && '_csrf' in body) {
    const v = (body as Record<string, unknown>)._csrf;
    if (typeof v === 'string') return v;
  }
  const header = req.get('x-csrf-token');
  return header ?? '';
}

@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE.has(req.method)) return true;
    const expected = Buffer.from(req.session?.csrfToken ?? '');
    const actual = Buffer.from(readToken(req));
    if (
      expected.length === 0 ||
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    ) {
      throw new CsrfError();
    }
    return true;
  }
}
