import type { User } from '../db/schema';

export type CurrentUser = Pick<User, 'id' | 'name' | 'email' | 'role' | 'mustChangePassword'>;

export interface FlashMessage {
  type: 'success' | 'error';
  text: string;
}

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    csrfToken?: string;
    flash?: FlashMessage[];
  }
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: CurrentUser;
  }
}
