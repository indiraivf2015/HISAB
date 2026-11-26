import type { NextFunction, Request, Response } from 'express';
import type { FlashMessage } from './request';

export function flash(req: Request, type: FlashMessage['type'], text: string): void {
  const list = req.session.flash ?? [];
  list.push({ type, text });
  req.session.flash = list;
}

/** Moves queued flash messages into the view locals for this request and clears them. */
export function flashMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.session?.flash?.length) {
    res.locals.flash = req.session.flash;
    delete req.session.flash;
  }
  next();
}
