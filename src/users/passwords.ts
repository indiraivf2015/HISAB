import * as argon2 from 'argon2';
import { randomInt } from 'crypto';

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 200;

export const hashPassword = (plain: string) => argon2.hash(plain, { type: argon2.argon2id });

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

export function checkPassword(pw: string): string | null {
  if (pw.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters`;
  if (pw.length > MAX_PASSWORD) return 'That password is too long';
  return null;
}

/** Something an admin can read out over the phone: "kx7m-p2qd-9tfr". No 0/o/1/l/i. */
export function generateTempPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const group = () =>
    Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return `${group()}-${group()}-${group()}`;
}
