import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { UsersService } from '../users/users.service';

/**
 * Loads the logged-in user on every request. Reading from the database each time means a
 * deactivation or role change takes effect on the very next click.
 */
@Injectable()
export class CurrentUserMiddleware implements NestMiddleware {
  constructor(private readonly users: UsersService) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = req.session?.userId;
      if (id) {
        const user = await this.users.findById(id);
        if (user && user.isActive) {
          req.user = {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            mustChangePassword: user.mustChangePassword,
          };
          res.locals.currentUser = req.user;
          res.locals.isAdmin = user.role === 'admin';
        } else {
          delete req.session.userId;
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  }
}
