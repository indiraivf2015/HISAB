import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';
import { databaseUrl } from './src/config/database-url';

const url = databaseUrl();
if (!url) {
  throw new Error(
    'No database configured. Set DATABASE_URL, or PG_HOST / PG_PORT / PG_DATABASE / PG_USER / PG_PASSWORD in .env.',
  );
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url },
  strict: true,
  verbose: true,
});
