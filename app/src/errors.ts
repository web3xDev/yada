/**
 * An error whose message is written for the person using Yada (what went
 * wrong, what to do). The API shows these as they are; any other error is
 * logged on the server and answered with a general message, so internal
 * details (file paths, provider answers, stack traces) never leave it.
 */
export class UserError extends Error {
  constructor(
    message: string,
    /** HTTP status to answer with. */
    readonly status = 400,
  ) {
    super(message);
    this.name = "UserError";
  }
}

export const GENERIC_ERROR = "Something went wrong on our side. Try again in a minute.";

/** The message safe to send back for `e`, logging anything that isn't a UserError. */
export function publicError(e: unknown, where = "api"): { status: number; message: string } {
  if (e instanceof UserError) return { status: e.status, message: e.message };
  console.error(`[${where}]`, e);
  return { status: 500, message: GENERIC_ERROR };
}
