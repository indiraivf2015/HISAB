import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import connectPgSimple from 'connect-pg-simple';
import express from 'express';
import session from 'express-session';
import hbs from 'hbs';
import helmet from 'helmet';
import { join } from 'path';
import type { Pool } from 'pg';
import { csrfTokenMiddleware } from './common/csrf';
import { flashMiddleware } from './common/flash';
import { registerHelpers, registerPartials } from './common/hbs';
import type { Env } from './config/env';
import { PG_POOL } from './db/db.module';

/** Project root, whether running from src/ (ts-node, jest) or dist/ (compiled). */
export const ROOT = join(__dirname, '..');

/**
 * Everything that sits in front of the Nest router. Shared by main.ts and the e2e tests so both
 * run the exact same stack. The app must be created with `bodyParser: false`: we register the
 * parsers here so they run before the session and CSRF layers.
 */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const isProd = config.get('NODE_ENV', { infer: true }) === 'production';

  if (isProd) app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          // Let plain-http local installs work; production should sit behind HTTPS anyway.
          upgradeInsecureRequests: isProd ? [] : null,
          formAction: ["'self'"],
        },
      },
      hsts: isProd,
    }),
  );

  app.useStaticAssets(join(ROOT, 'public'), { maxAge: isProd ? '7d' : 0, index: false });

  app.use(express.urlencoded({ extended: true, limit: '200kb', parameterLimit: 2000 }));
  app.use(express.json({ limit: '50kb' }));

  const PgStore = connectPgSimple(session);
  app.use(
    session({
      store: new PgStore({
        pool: app.get<Pool>(PG_POOL),
        tableName: 'session',
        createTableIfMissing: false,
      }),
      name: 'hisaab.sid',
      secret: config.get('SESSION_SECRET', { infer: true }),
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProd,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      },
    }),
  );
  app.use(csrfTokenMiddleware);
  app.use(flashMiddleware);

  registerHelpers(hbs);
  registerPartials(hbs, join(ROOT, 'views', 'partials'));
  app.setBaseViewsDir(join(ROOT, 'views'));
  app.setViewEngine('hbs');
  app.set('view options', { layout: 'layouts/main' });
  if (isProd) app.enable('view cache');

  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
}
