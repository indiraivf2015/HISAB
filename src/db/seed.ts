/**
 * Creates the first admin from ADMIN_NAME / ADMIN_EMAIL / ADMIN_PASSWORD.
 * Safe to run repeatedly: if a user with that email exists, nothing changes.
 */
import 'dotenv/config';
import * as argon2 from 'argon2';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { databaseUrl } from '../config/database-url';
import * as schema from './schema';

async function main() {
  const { ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  const DATABASE_URL = databaseUrl();
  if (!DATABASE_URL) throw new Error('Set DATABASE_URL or the PG_* variables in .env');
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD)
    throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD in .env');
  if (ADMIN_PASSWORD.length < 8) throw new Error('ADMIN_PASSWORD must be at least 8 characters');

  const pool = new Pool({ connectionString: DATABASE_URL });
  const db = drizzle({ client: pool, schema });
  const email = ADMIN_EMAIL.trim().toLowerCase();

  try {
    const [existing] = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, email));
    if (existing) {
      console.log(`Admin ${email} already exists. Nothing to do.`);
      return;
    }
    await db.transaction(async (tx) => {
      const [admin] = await tx
        .insert(schema.users)
        .values({
          name: (ADMIN_NAME ?? 'Admin').trim() || 'Admin',
          email,
          role: 'admin',
          passwordHash: await argon2.hash(ADMIN_PASSWORD, { type: argon2.argon2id }),
          // The env password is known to whoever set up the server, so ask for a new one.
          mustChangePassword: true,
        })
        .returning();
      await tx.insert(schema.activityLog).values({
        actorId: admin.id,
        action: 'user_created',
        details: {
          userId: admin.id,
          name: admin.name,
          email: admin.email,
          role: 'admin',
          seeded: true,
        },
      });
    });
    console.log(`Created admin ${email}. Log in and you'll be asked to set a new password.`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
