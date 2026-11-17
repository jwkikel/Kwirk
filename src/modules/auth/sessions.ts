import { and, eq, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { sessions, suspensions, users } from "@/db/schema";
import { hashToken, looksLikeToken, newToken } from "./tokens";

// Fixed-length sessions. The cookie carries the raw token; the database only has its hash.
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  role: "user" | "moderator" | "admin";
  emailVerified: boolean;
}

export interface SessionInfo {
  sessionId: string;
  user: PublicUser;
  suspended: boolean;
}

export async function createSession(
  userId: string,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await db.insert(sessions).values({ id: hashToken(token), userId, expiresAt });
  // Opportunistic cleanup of this user's expired sessions.
  await db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, now)));
  return { token, expiresAt };
}

export async function isSuspended(userId: string, now: Date = new Date()): Promise<boolean> {
  const rows = await db
    .select({ id: suspensions.id })
    .from(suspensions)
    .where(
      and(
        eq(suspensions.userId, userId),
        lt(suspensions.startsAt, new Date(now.getTime() + 1)),
        or(isNull(suspensions.endsAt), gt(suspensions.endsAt, now)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Resolve a cookie token to a live session and its user, or null. */
export async function findSession(token: string, now: Date = new Date()): Promise<SessionInfo | null> {
  if (!looksLikeToken(token)) return null;
  const [row] = await db
    .select({
      sessionId: sessions.id,
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      emailVerified: sql<boolean>`${users.emailVerifiedAt} is not null`,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, hashToken(token)), gt(sessions.expiresAt, now), isNull(users.deletedAt)))
    .limit(1);
  if (!row) return null;
  return {
    sessionId: row.sessionId,
    user: { id: row.id, email: row.email, displayName: row.displayName, role: row.role, emailVerified: row.emailVerified },
    suspended: await isSuspended(row.id, now),
  };
}

export async function revokeSessionByToken(token: string): Promise<void> {
  if (!looksLikeToken(token)) return;
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

/** Revoke all of a user's sessions, optionally keeping one (e.g. the current device). */
export async function revokeUserSessions(userId: string, exceptSessionId?: string): Promise<void> {
  await db
    .delete(sessions)
    .where(
      exceptSessionId
        ? and(eq(sessions.userId, userId), ne(sessions.id, exceptSessionId))
        : eq(sessions.userId, userId),
    );
}
