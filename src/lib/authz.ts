// Single authorization layer (API design: "one authorization layer").
// Roles form a strict hierarchy: admin > moderator > user > guest.

export const ROLES = ["guest", "user", "moderator", "admin"] as const;
export type Role = (typeof ROLES)[number];

const rank: Record<Role, number> = { guest: 0, user: 1, moderator: 2, admin: 3 };

/** True if `actual` is at least `required` in the hierarchy. */
export function hasRole(actual: Role, required: Role): boolean {
  return rank[actual] >= rank[required];
}

export class HttpError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 412 | 413 | 422 | 428 | 429 | 503,
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export interface Actor {
  id: string | null; // null for guests
  role: Role;
  suspended: boolean;
  /** Has proven control of their email address. Always false for guests. */
  emailVerified: boolean;
}

/**
 * 401 for guests, 403 for insufficient role. Pass `write` to also block suspended users, and
 * `verified` to require a confirmed email address (for anything public-facing).
 */
export function requireRole(actor: Actor, required: Role, opts: { write?: boolean; verified?: boolean } = {}): void {
  if (required !== "guest" && actor.role === "guest") throw new HttpError(401, "unauthenticated");
  if (!hasRole(actor.role, required)) throw new HttpError(403, "forbidden");
  if (opts.write && actor.suspended) throw new HttpError(403, "account_suspended");
  if (opts.verified && !actor.emailVerified) {
    throw new HttpError(403, "email_unverified", "Verify your email address first. We sent you a link; you can request another from the banner at the top of the page.");
  }
}

/** Owner-only resources: 404 (not 403) to the wrong user so existence does not leak. */
export function requireOwner(actor: Actor, ownerId: string): void {
  if (actor.id !== ownerId) throw new HttpError(404, "not_found");
}
