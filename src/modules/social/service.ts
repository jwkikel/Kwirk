import { and, asc, count, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { comments, likes, reports, submissions, users } from "@/db/schema";
import { HttpError } from "@/lib/authz";
import { publiclyVisible } from "@/modules/gallery/visibility";
import type { REPORT_CATEGORIES } from "./validation";

// Likes, comments, and reports. Every operation first checks that the target is publicly
// visible, so none of them can be used to discover or interact with unapproved work: anything
// else is a plain 404.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

const notFound = (what = "Item") => new HttpError(404, "not_found", `${what} not found.`);
const isUniqueViolation = (e: unknown, constraint?: string) => {
  const pg = ((e as { cause?: unknown })?.cause ?? e) as { code?: string; constraint_name?: string };
  return pg?.code === "23505" && (!constraint || pg.constraint_name === constraint);
};

/** Lock the submission row (so counts stay exact under concurrency) if it is public. */
async function lockPublicSubmission(tx: Tx, id: string): Promise<void> {
  const rows = await tx
    .select({ id: submissions.id })
    .from(submissions)
    .where(and(eq(submissions.id, id), publiclyVisible()))
    .for("update")
    .limit(1);
  if (rows.length === 0) throw notFound();
}

// ---------------------------------------------------------------- likes

export interface LikeState {
  liked: boolean;
  likeCount: number;
}

/** Idempotent: liking twice leaves one like and one count. */
export async function likeSubmission(userId: string, submissionId: string): Promise<LikeState> {
  return db.transaction(async (tx) => {
    await lockPublicSubmission(tx, submissionId);
    const inserted = await tx
      .insert(likes)
      .values({ userId, submissionId })
      .onConflictDoNothing()
      .returning({ userId: likes.userId });
    if (inserted.length > 0) {
      await tx.update(submissions).set({ likeCount: sql`${submissions.likeCount} + 1` }).where(eq(submissions.id, submissionId));
    }
    return { liked: true, likeCount: await likeCount(tx, submissionId) };
  });
}

/** Idempotent: removing a like that isn't there changes nothing. */
export async function unlikeSubmission(userId: string, submissionId: string): Promise<LikeState> {
  return db.transaction(async (tx) => {
    await lockPublicSubmission(tx, submissionId);
    const removed = await tx
      .delete(likes)
      .where(and(eq(likes.userId, userId), eq(likes.submissionId, submissionId)))
      .returning({ userId: likes.userId });
    if (removed.length > 0) {
      await tx.update(submissions).set({ likeCount: sql`${submissions.likeCount} - 1` }).where(eq(submissions.id, submissionId));
    }
    return { liked: false, likeCount: await likeCount(tx, submissionId) };
  });
}

async function likeCount(tx: Tx, submissionId: string): Promise<number> {
  const [row] = await tx.select({ n: submissions.likeCount }).from(submissions).where(eq(submissions.id, submissionId));
  return row?.n ?? 0;
}

export async function hasLiked(userId: string, submissionId: string): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(likes)
    .where(and(eq(likes.userId, userId), eq(likes.submissionId, submissionId)));
  return (row?.n ?? 0) > 0;
}

// ------------------------------------------------------------- comments

export interface CommentDto {
  id: string;
  /** Null for a removed comment: the text is never served once removed. */
  body: string | null;
  status: "visible" | "removed";
  /** For a tombstone: whether the author or a moderator took it down. */
  removedBy: "author" | "moderator" | null;
  author: { displayName: string };
  createdAt: Date;
  mine: boolean;
}

export interface CommentPage {
  items: CommentDto[];
  total: number;
  commentCount: number;
}

const toComment = (
  r: { id: string; body: string; status: "visible" | "removed"; authorId: string; removedBy: string | null; authorName: string; createdAt: Date },
  viewerId: string | null,
): CommentDto => ({
  id: r.id,
  body: r.status === "visible" ? r.body : null,
  status: r.status,
  removedBy: r.status === "removed" ? (r.removedBy === r.authorId ? "author" : "moderator") : null,
  author: { displayName: r.authorName },
  createdAt: r.createdAt,
  mine: viewerId !== null && r.authorId === viewerId,
});

const COMMENT_COLUMNS = {
  id: comments.id,
  body: comments.body,
  status: comments.status,
  authorId: comments.authorId,
  removedBy: comments.removedBy,
  authorName: users.displayName,
  createdAt: comments.createdAt,
};

/** Oldest first. Removed comments stay as tombstones, so positions never shift between pages. */
export async function listComments(
  submissionId: string,
  viewerId: string | null,
  options: { limit?: number; offset?: number } = {},
): Promise<CommentPage> {
  const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  const [sub] = await db
    .select({ commentCount: submissions.commentCount })
    .from(submissions)
    .where(and(eq(submissions.id, submissionId), publiclyVisible()))
    .limit(1);
  if (!sub) throw notFound();

  const where = eq(comments.submissionId, submissionId);
  const [totalRow] = await db.select({ n: count() }).from(comments).where(where);
  const rows = await db
    .select(COMMENT_COLUMNS)
    .from(comments)
    .innerJoin(users, eq(users.id, comments.authorId))
    .where(where)
    .orderBy(asc(comments.createdAt), asc(comments.id))
    .limit(limit)
    .offset(Math.max(0, options.offset ?? 0));
  return { items: rows.map((r) => toComment(r, viewerId)), total: totalRow?.n ?? 0, commentCount: sub.commentCount };
}

export async function postComment(userId: string, submissionId: string, body: string): Promise<{ comment: CommentDto; commentCount: number }> {
  return db.transaction(async (tx) => {
    await lockPublicSubmission(tx, submissionId);
    const [created] = await tx.insert(comments).values({ submissionId, authorId: userId, body }).returning({ id: comments.id });
    if (!created) throw new Error("Insert returned no row");
    const [updated] = await tx
      .update(submissions)
      .set({ commentCount: sql`${submissions.commentCount} + 1` })
      .where(eq(submissions.id, submissionId))
      .returning({ n: submissions.commentCount });
    const [row] = await tx
      .select(COMMENT_COLUMNS)
      .from(comments)
      .innerJoin(users, eq(users.id, comments.authorId))
      .where(eq(comments.id, created.id));
    return { comment: toComment(row!, userId), commentCount: updated?.n ?? 0 };
  });
}

/**
 * Take a comment down: turn it into a tombstone, keep the count in step, and resolve any open
 * reports about it. Shared by the author's own delete and by moderators. The conditional UPDATE
 * means two simultaneous removals decrement the count once. Returns false if it was already removed.
 */
export async function removeComment(
  tx: Tx,
  commentId: string,
  removedBy: string,
  resolveReportsAs: "dismissed" | "actioned",
): Promise<{ removed: boolean; submissionId: string | null }> {
  const [row] = await tx
    .update(comments)
    .set({ status: "removed", removedAt: new Date(), removedBy })
    .where(and(eq(comments.id, commentId), eq(comments.status, "visible")))
    .returning({ submissionId: comments.submissionId });
  if (!row) return { removed: false, submissionId: null };

  await tx
    .update(submissions)
    .set({ commentCount: sql`greatest(${submissions.commentCount} - 1, 0)` })
    .where(eq(submissions.id, row.submissionId));
  await tx
    .update(reports)
    .set({ status: resolveReportsAs, resolvedAt: new Date() })
    .where(and(eq(reports.commentId, commentId), eq(reports.status, "open")));
  return { removed: true, submissionId: row.submissionId };
}

/** Authors delete their own comments (suspended users too: it only removes their own words). */
export async function deleteOwnComment(userId: string, commentId: string): Promise<{ commentCount: number }> {
  return db.transaction(async (tx) => {
    const [c] = await tx
      .select({ authorId: comments.authorId, status: comments.status, submissionId: comments.submissionId })
      .from(comments)
      .where(eq(comments.id, commentId))
      .limit(1);
    // Someone else's comment is "not found", so existence is not revealed.
    if (!c || c.authorId !== userId) throw notFound("Comment");

    await removeComment(tx, commentId, userId, "dismissed"); // idempotent: already removed is fine
    const [sub] = await tx.select({ n: submissions.commentCount }).from(submissions).where(eq(submissions.id, c.submissionId));
    return { commentCount: sub?.n ?? 0 };
  });
}

// -------------------------------------------------------------- reports

const alreadyReported = () => new HttpError(409, "already_reported", "You've already reported this.");

export async function reportSubmission(
  reporterId: string,
  submissionId: string,
  input: { category: ReportCategory; note: string },
): Promise<{ id: string }> {
  const [visible] = await db
    .select({ id: submissions.id })
    .from(submissions)
    .where(and(eq(submissions.id, submissionId), publiclyVisible()))
    .limit(1);
  if (!visible) throw notFound();
  try {
    const [row] = await db
      .insert(reports)
      .values({ reporterId, submissionId, category: input.category, note: input.note })
      .returning({ id: reports.id });
    return { id: row!.id };
  } catch (e) {
    if (isUniqueViolation(e, "reports_reporter_submission_uniq")) throw alreadyReported();
    throw e;
  }
}

export async function reportComment(
  reporterId: string,
  commentId: string,
  input: { category: ReportCategory; note: string },
): Promise<{ id: string }> {
  // Reportable only while the comment is visible and its submission is public.
  const [visible] = await db
    .select({ id: comments.id })
    .from(comments)
    .innerJoin(submissions, eq(submissions.id, comments.submissionId))
    .where(and(eq(comments.id, commentId), eq(comments.status, "visible"), publiclyVisible()))
    .limit(1);
  if (!visible) throw notFound("Comment");
  try {
    const [row] = await db
      .insert(reports)
      .values({ reporterId, commentId, category: input.category, note: input.note })
      .returning({ id: reports.id });
    return { id: row!.id };
  } catch (e) {
    if (isUniqueViolation(e, "reports_reporter_comment_uniq")) throw alreadyReported();
    throw e;
  }
}
