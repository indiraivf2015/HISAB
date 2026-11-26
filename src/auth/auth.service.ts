import { Injectable } from '@nestjs/common';
import type { User } from '../db/schema';
import { hashPassword, verifyPassword } from '../users/passwords';
import { UsersService } from '../users/users.service';

@Injectable()
export class AuthService {
  /** Verified against when the email is unknown, so timing doesn't reveal which emails exist. */
  private readonly dummyHash = hashPassword('not-a-real-password-just-timing');

  constructor(private readonly users: UsersService) {}

  /** Returns the user only for a correct password on an active account. */
  async verify(email: string, password: string): Promise<User | null> {
    const user = await this.users.findByEmail(email);
    if (!user) {
      await verifyPassword(await this.dummyHash, password);
      return null;
    }
    const ok = await verifyPassword(user.passwordHash, password);
    if (!ok || !user.isActive) return null;
    return user;
  }
}
