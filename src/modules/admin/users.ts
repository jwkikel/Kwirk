import { and, count, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { comments, likes, moderationActions, projects, reports, submissions, suspensions, users } from "@/db/schema";
import { HttpError } from "@/lib/authz";
import { lockAdminChanges, otherAdminCount } from "@/modules/auth/role-lock";
import { MAX_SUSPENSION_MS, ROLE_VALUES } from "./validation";

// Administrator operations on users. Every state change writes a moderation_actions row in the
// same transaction, so the audit log cannot disagree with the data.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Role = (typeof ROLE_VALUES)[number];

const notFound = () => new HttpError(404, "not_found", "User not found.");

/** Escape LIKE wildcards so a search for "%" or "_" matches those characters literally. */
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// "Active" is judged by the database clock at the moment of the statement (not a timestamp taken
// earlier in Node, and not the transaction's start). Two simultaneous lifts then agree: once one
// has ended a suspension, the other sees it as over, rather than "still active" by a few
// milliseconds of clock difference.
const activeNow = () =>
  and(sql`${suspensions.startsAt} <= clock_timestamp()`, or(isNull(suspensions.endsAt), sql`${suspensions.endsAt} > clock_timestamp()`));

export interface AdminUserRow {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  createdAt: Date;
  deleted: boolean;
  suspended: boolean;
}

export async function listUsers(
  options: { q?: string; role?: Role; includeDeleted?: boolean; limit?: number; offset?: number } = {},
): Promise<{ items: AdminUserRow[]; total: number }> {
  const limit = Math.min(100, Math.max(1, options.limit ?? 25));
  const q = options.q?.trim();
  const where = and(
    options.includeDeleted ? undefined : isNull(users.deletedAt),
    options.role ? eq(users.role, options.role) : undefined,
    q ? or(ilike(users.email, likePattern(q)), ilike(users.displayName, likePattern(q))) : undefined,
  );

  const [totalRow] = await db.select({ n: count() }).from(users).where(where);
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      createdAt: users.createdAt,
      deletedAt: users.deletedAt,
      // Written with explicit table names: drizzle renders columns unqualified in a single-table
      // select, which would make the outer `id` resolve to the subquery's own table.
      suspended: sql<boolean>`exists (select 1 from suspensions s where s.user_id = "users"."id"
        and s.starts_at <= now() and (s.ends_at is null or s.ends_at > now()))`,
    })
    .from(users)
    .where(where)
    .orderBy(desc(users.createdAt), desc(users.id))
    .limit(limit)
    .offset(Math.max(0, options.offset ?? 0));

  return {
    items: rows.map(({ deletedAt, ...r }) => ({ ...r, deleted: deletedAt !== null })),
    total: totalRow?.n ?? 0,
  };
}

export interface SuspensionRow {
  id: string;
  reason: string;
  startsAt: Date;
  endsAt: Date | null;
  active: boolean;
  imposedBy: string;
}

export interface AdminUserDetail extends AdminUserRow {
  suspensions: SuspensionRow[];
  activity: {
    projects: number;
    submissions: { total: number; approved: number; rejected: number; pending: number };
    comments: number;
    likesGiven: number;
    reportsFiled: number;
  };
}

export async function getUserDetail(id: string): Promise<AdminUserDetail> {
  const now = new Date();
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!u) throw notFound();

  const imposer = alias(users, "imposer");
  const susp = await db
    .select({
      id: suspensions.id,
      reason: suspensions.reason,
      startsAt: suspensions.startsAt,
      endsAt: suspensions.endsAt,
      imposedBy: imposer.displayName,
    })
    .from(suspensions)
    .innerJoin(imposer, eq(imposer.id, suspensions.imposedBy))
    .where(eq(suspensions.userId, id))
    .orderBy(desc(suspensions.startsAt));

  const one = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  const subRows = await db
    .select({ status: submissions.status, n: count() })
    .from(submissions)
    .where(eq(submissions.authorId, id))
    .groupBy(submissions.status);
  const sub = (s: string) => subRows.find((r) => r.status === s)?.n ?? 0;

  const [projectsN, commentsN, likesN, reportsN] = await Promise.all([
    one(db.select({ n: count() }).from(projects).where(eq(projects.ownerId, id))),
    one(db.select({ n: count() }).from(comments).where(eq(comments.authorId, id))),
    one(db.select({ n: count() }).from(likes).where(eq(likes.userId, id))),
    one(db.select({ n: count() }).from(reports).where(eq(reports.reporterId, id))),
  ]);

  const suspended = susp.some((s) => s.startsAt <= now && (s.endsAt === null || s.endsAt > now));
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    createdAt: u.createdAt,
    deleted: u.deletedAt !== null,
    suspended,
    suspensions: susp.map((s) => ({
      ...s,
      active: s.startsAt <= now && (s.endsAt === null || s.endsAt > now),
    })),
    activity: {
      projects: projectsN,
      submissions: { total: subRows.reduce((a, r) => a + r.n, 0), approved: sub("approved"), rejected: sub("rejected"), pending: sub("pending") },
      comments: commentsN,
      likesGiven: likesN,
      reportsFiled: reportsN,
    },
  };
}

async function audit(
  tx: Tx,
  actorId: string,
  action: "role_change" | "suspend" | "lift_suspension",
  userId: string,
  reason: string | null,
  beforeAfter: unknown,
) {
  await tx.insert(moderationActions).values({ actorId, action, targetType: "user", targetId: userId, reason, beforeAfter });
}

/**
 * Set a user's role. Admin only (enforced by the route). You cannot change your own role, and the
 * last admin can never be demoted: the check runs under a lock shared with account deletion, so
 * two admins demoting each other at once cannot leave the site without one.
 */
export async function setRole(actorId: string, userId: string, role: Role, reason: string | null): Promise<AdminUserDetail> {
  if (actorId === userId) {
    throw new HttpError(403, "self_change", "You can't change your own role. Ask another admin.");
  }
  await db.transaction(async (tx) => {
    await lockAdminChanges(tx);
    const [target] = await tx
      .select({ role: users.role, deletedAt: users.deletedAt })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!target) throw notFound();
    if (target.deletedAt) throw new HttpError(409, "user_deleted", "That account has been deleted.");
    if (target.role === role) return; // nothing changes, so nothing is recorded

    if (target.role === "admin" && (await otherAdminCount(tx, userId)) === 0) {
      throw new HttpError(409, "last_admin", "That is the only admin. Promote someone else first.");
    }
    await tx.update(users).set({ role }).where(eq(users.id, userId));
    await audit(tx, actorId, "role_change", userId, reason, { role: { from: target.role, to: role } });
  });
  return getUserDetail(userId);
}

export async function suspendUser(
  actorId: string,
  userId: string,
  input: { reason: string; endsAt: Date | null },
): Promise<AdminUserDetail> {
  if (actorId === userId) throw new HttpError(403, "self_change", "You can't suspend yourself.");
  if (input.endsAt && input.endsAt.getTime() - Date.now() > MAX_SUSPENSION_MS) {
    throw new HttpError(422, "validation_error", "A suspension can last at most 5 years.");
  }
  await db.transaction(async (tx) => {
    // Locking the user's row serialises suspensions, so two requests cannot both pass the check.
    const [target] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, userId)).for("update");
    if (!target) throw notFound();
    if (target.deletedAt) throw new HttpError(409, "user_deleted", "That account has been deleted.");

    const [already] = await tx
      .select({ id: suspensions.id })
      .from(suspensions)
      .where(and(eq(suspensions.userId, userId), activeNow()))
      .limit(1);
    if (already) throw new HttpError(409, "already_suspended", "That user is already suspended. Lift it first to change it.");

    const [created] = await tx
      .insert(suspensions)
      .values({ userId, imposedBy: actorId, reason: input.reason, endsAt: input.endsAt }) // starts now (database clock)
      .returning({ id: suspensions.id });
    await audit(tx, actorId, "suspend", userId, input.reason, { suspensionId: created!.id, endsAt: input.endsAt });
  });
  return getUserDetail(userId);
}

export async function liftSuspension(actorId: string, userId: string, suspensionId: string): Promise<AdminUserDetail> {
  await db.transaction(async (tx) => {
    // Conditional on still being active, so lifting twice (or racing) records one entry.
    const lifted = await tx
      .update(suspensions)
      .set({ endsAt: sql`clock_timestamp()` })
      .where(and(eq(suspensions.id, suspensionId), eq(suspensions.userId, userId), activeNow()))
      .returning({ id: suspensions.id, reason: suspensions.reason });
    if (lifted.length === 0) {
      const [exists] = await tx
        .select({ id: suspensions.id })
        .from(suspensions)
        .where(and(eq(suspensions.id, suspensionId), eq(suspensions.userId, userId)));
      if (!exists) throw new HttpError(404, "not_found", "Suspension not found.");
      throw new HttpError(409, "not_active", "That suspension is not active.");
    }
    await audit(tx, actorId, "lift_suspension", userId, null, { suspensionId });
  });
  return getUserDetail(userId);
}

export async function adminOverview(): Promise<{ users: number; admins: number; moderators: number; suspended: number }> {
  const [row] = await db.execute<{ users: number; admins: number; moderators: number; suspended: number }>(sql`
    select
      (select count(*)::int from users where deleted_at is null) as users,
      (select count(*)::int from users where deleted_at is null and role = 'admin') as admins,
      (select count(*)::int from users where deleted_at is null and role = 'moderator') as moderators,
      (select count(distinct user_id)::int from suspensions
         where starts_at <= now() and (ends_at is null or ends_at > now())) as suspended`);
  return { users: row?.users ?? 0, admins: row?.admins ?? 0, moderators: row?.moderators ?? 0, suspended: row?.suspended ?? 0 };
}
