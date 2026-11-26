/** Thrown by guards that need to send the browser somewhere else (login, forced password change). */
export class RedirectException extends Error {
  constructor(readonly url: string) {
    super(`Redirect to ${url}`);
  }
}
