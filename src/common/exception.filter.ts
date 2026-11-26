import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CsrfError } from './csrf';
import { RedirectException } from './redirect.exception';

const COPY: Record<number, { title: string; message: string }> = {
  400: {
    title: 'That didn’t look right',
    message: 'The request was malformed. Go back and try again.',
  },
  403: { title: 'Not yours to see', message: 'You don’t have access to this page.' },
  404: { title: 'Nothing here', message: 'This page doesn’t exist, or it was removed.' },
  429: { title: 'Slow down', message: 'Too many attempts. Wait a minute and try again.' },
  500: {
    title: 'Something broke',
    message: 'An unexpected error happened on our side. It has been logged.',
  },
};

@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();
    if (res.headersSent) return;

    if (exception instanceof RedirectException) {
      res.redirect(303, exception.url);
      return;
    }

    if (exception instanceof ThrottlerException && req.path === '/login') {
      const body = req.body as { email?: unknown } | undefined;
      res.status(429).render('auth/login', {
        title: 'Log in',
        bare: true,
        email: typeof body?.email === 'string' ? body.email : '',
        error: 'Too many attempts. Wait a minute and try again.',
      });
      return;
    }

    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    if (status >= 500) {
      this.logger.error(
        `${req.method} ${req.originalUrl}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    const copy = COPY[status] ?? COPY[status >= 500 ? 500 : 400];
    const message = exception instanceof CsrfError ? exception.message : copy.message;
    const view = [403, 404].includes(status)
      ? `errors/${status}`
      : status >= 500
        ? 'errors/500'
        : 'errors/error';
    res.status(status).render(view, { title: copy.title, heading: copy.title, message, status });
  }
}
