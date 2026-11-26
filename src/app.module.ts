import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { ActivityModule } from './activity/activity.module';
import { AuthModule } from './auth/auth.module';
import { CurrentUserMiddleware } from './auth/current-user.middleware';
import { AuthGuard } from './auth/guards';
import { CsrfGuard } from './common/csrf';
import { AppExceptionFilter } from './common/exception.filter';
import { Env, validateEnv } from './config/env';
import { DbModule } from './db/db.module';
import { GroupsModule } from './groups/groups.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => [
        { name: 'default', ttl: 60_000, limit: config.get('LOGIN_RATE_LIMIT', { infer: true }) },
      ],
    }),
    DbModule,
    ActivityModule,
    UsersModule,
    AuthModule,
    GroupsModule,
  ],
  providers: [
    // Order matters: CSRF is checked before anything else looks at the request.
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AppExceptionFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CurrentUserMiddleware).forRoutes('{*splat}');
  }
}
