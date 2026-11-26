/**
 * Builds the Postgres connection string.
 *
 * If PG_HOST is set, the connection is assembled from PG_HOST / PG_PORT / PG_DATABASE / PG_USER /
 * PG_PASSWORD (handy behind an SSH tunnel to RDS, and no URL-escaping of passwords by hand).
 * Otherwise DATABASE_URL is used as-is.
 *
 * PG_SSL controls encryption for the PG_* form:
 *   no-verify (default) encrypt, but don't check the certificate. Use this through a tunnel to
 *                       localhost, where the RDS certificate can't match the host name.
 *   require             encrypt and verify the certificate.
 *   disable             no encryption (local Postgres).
 */
type EnvLike = Record<string, string | undefined>;

export function databaseUrl(env: EnvLike = process.env): string | undefined {
  if (!env.PG_HOST) return env.DATABASE_URL;
  const enc = encodeURIComponent;
  const user = env.PG_USER ?? '';
  const auth = env.PG_PASSWORD ? `${enc(user)}:${enc(env.PG_PASSWORD)}` : enc(user);
  const port = env.PG_PORT || '5432';
  const db = env.PG_DATABASE ?? '';
  const ssl = (env.PG_SSL || 'no-verify').toLowerCase();
  const sslmode = ssl === 'require' ? 'verify-full' : ssl === 'disable' ? 'disable' : 'no-verify';
  return `postgres://${auth}@${env.PG_HOST}:${port}/${enc(db)}?sslmode=${sslmode}`;
}
