import { plainToInstance, Type } from 'class-transformer';
import { IsIn, IsInt, IsString, Max, Min, MinLength, validateSync } from 'class-validator';
import { databaseUrl } from './database-url';

export class Env {
  /** Either set directly, or assembled from PG_HOST/PG_PORT/... (see database-url.ts). */
  @IsString({
    message: 'Set DATABASE_URL, or PG_HOST / PG_PORT / PG_DATABASE / PG_USER / PG_PASSWORD',
  })
  @MinLength(1)
  DATABASE_URL!: string;

  @IsString()
  @MinLength(16, { message: 'SESSION_SECRET must be at least 16 characters' })
  SESSION_SECRET!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @IsIn(['development', 'production', 'test'])
  NODE_ENV: 'development' | 'production' | 'test' = 'development';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  LOGIN_RATE_LIMIT: number = 5;
}

export function validateEnv(config: Record<string, unknown>): Env {
  const strings = Object.fromEntries(
    Object.entries(config).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
  const env = plainToInstance(
    Env,
    { ...config, DATABASE_URL: databaseUrl(strings) },
    { enableImplicitConversion: false },
  );
  const errors = validateSync(env, { skipMissingProperties: false });
  if (errors.length) {
    const lines = errors.flatMap((e) => Object.values(e.constraints ?? {}));
    throw new Error(`Invalid environment:\n  ${lines.join('\n  ')}`);
  }
  return env;
}
