import { and, asc, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { moderationActions, reports, submissionTags, submissions, tags, users } from "@/db/schema";
import { HttpError } from "@/lib/authz";
import { type SubmissionStatus, assertTransition, canDecide } from "@/lib/submission-state";
import { imageUrl } from "@/modules/images/service";

// Moderator decisions on submissions. Every decision is one transaction that changes the status
// and appends a moderation_actions row, so the audit log can never disagree with the data.

export type DecisionAction = "approve" | "reject" | "unpublish";

const TARGET: Record<DecisionAction, { from: SubmissionStatus; to: SubmissionStatus }> = {
  approve: { from: "pending", to: "approved" },
  reject: { from: "pending", to: "rejected" },
  unpublish: { from: "approved", to: "unpublished" },
};

export interface QueueItem {
  id: string;
  title: string;
  status: SubmissionStatus;
  statusReason: string | null;
  submittedAt: Date;
  decidedAt: Date | null;
  thumbnailUrl: string;
  tags: string[];
  author: { id: string; displayName: string };
  /** The viewing moderator wrote this, so they cannot approve or reject it. */
  isOwn: boolean;
  /** Categories the automatic screening flagged (empty: nothing found or not screened). */
  scanFlags: string[];
}

export interface ReviewDetail extends QueueItem {
  description: string;
  imageUrl: string;
  author: { id: string; displayName: string; joinedAt: Date; approved: number; rejected: number; total: number };
  history: Array<{
    id: string;
    action: string;
    reason: string | null;
    at: Date;
    actor: string;
  }>;
}

const notFound = () => new HttpError(404, "not_found", "Submission not found.");

async function tagsFor(ids: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (ids.length === 0) return map;
  const rows = await db
    .select({ submissionId: submissionTags.submissionId, name: tags.name })
    .from(submissionTags)
    .innerJoin(tags, eq(tags.id, submissionTags.tagId))
    .where(inArray(submissionTags.submissionId, ids))
    .orderBy(tags.name);
  for (const r of rows) map.set(r.submissionId, [...(map.get(r.submissionId) ?? []), r.name]);
  return map;
}

const QUEUE_COLUMNS = {
  id: submissions.id,
  title: submissions.title,
  status: submissions.status,
  statusReason: submissions.statusReason,
  submittedAt: submissions.submittedAt,
  decidedAt: submissions.decidedAt,
  snapshotImageId: submissions.snapshotImageId,
  thumbnailImageId: submissions.thumbnailImageId,
  authorId: users.id,
  authorName: users.displayName,
  scanFlags: submissions.scanFlags,
};

type QueueRow = {
  scanFlags: string[] | null;
  id: string;
  title: string;
  status: SubmissionStatus;
  statusReason: string | null;
  submittedAt: Date;
  decidedAt: Date | null;
  snapshotImageId: string;
  thumbnailImageId: string | null;
  authorId: string;
  authorName: string;
};

const toItem = (r: QueueRow, tagNames: string[], moderatorId: string): QueueItem => ({
  id: r.id,
  title: r.title,
  status: r.status,
  statusReason: r.statusReason,
  submittedAt: r.submittedAt,
  decidedAt: r.decidedAt,
  thumbnailUrl: imageUrl(r.thumbnailImageId ?? r.snapshotImageId),
  tags: tagNames,
  author: { id: r.authorId, displayName: r.authorName },
  isOwn: r.authorId === moderatorId,
  scanFlags: r.scanFlags ?? [],
});

/** Counts for the hub. */
export async function moderationSummary(): Promise<{ pending: number; approved: number; openReports: number }> {
  const rows = await db
    .select({ status: submissions.status, n: count() })
    .from(submissions)
    .where(inArray(submissions.status, ["pending", "approved"]))
    .groupBy(submissions.status);
  const get = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
  const [open] = await db.select({ n: count() }).from(reports).where(eq(reports.status, "open"));
  return { pending: get("pending"), approved: get("approved"), openReports: open?.n ?? 0 };
}

/** The queue: oldest first, so nobody waits behind newer work. */
export async function listQueue(
  moderatorId: string,
  options: { status?: SubmissionStatus; limit?: number; offset?: number } = {},
): Promise<{ items: QueueItem[]; total: number }> {
  const status = options.status ?? "pending";
  const limit = Math.min(100, Math.max(1, options.limit ?? 25));
  const where = eq(submissions.status, status);

  const [totalRow] = await db.select({ n: count() }).from(submissions).where(where);
  const rows = await db
    .select(QUEUE_COLUMNS)
    .from(submissions)
    .innerJoin(users, eq(users.id, submissions.authorId))
    .where(where)
    // Pending work: screened-and-flagged first, then oldest first. Finished work: newest first.
    .orderBy(
      ...(status === "pending"
        ? [desc(sql`coalesce(cardinality(${submissions.scanFlags}), 0) > 0`), asc(submissions.submittedAt), asc(submissions.id)]
        : [desc(submissions.submittedAt), desc(submissions.id)]),
    )
    .limit(limit)
    .offset(Math.max(0, options.offset ?? 0));

  const tagMap = await tagsFor(rows.map((r) => r.id));
  return { items: rows.map((r) => toItem(r, tagMap.get(r.id) ?? [], moderatorId)), total: totalRow?.n ?? 0 };
}

/** The oldest pending submission the moderator is allowed to decide, other than `exceptId`. */
export async function nextPending(moderatorId: string, exceptId?: string): Promise<string | null> {
  const [row] = await db
    .select({ id: submissions.id })
    .from(submissions)
    .where(
      and(
        eq(submissions.status, "pending"),
        ne(submissions.authorId, moderatorId),
        exceptId ? ne(submissions.id, exceptId) : undefined,
      ),
    )
    .orderBy(asc(submissions.submittedAt), asc(submissions.id))
    .limit(1);
  return row?.id ?? null;
}

/** Everything a moderator needs to decide: the work, the author's track record, prior decisions. */
export async function getReviewDetail(moderatorId: string, id: string): Promise<ReviewDetail> {
  const [row] = await db
    .select({ ...QUEUE_COLUMNS, description: submissions.description, joinedAt: users.createdAt })
    .from(submissions)
    .innerJoin(users, eq(users.id, submissions.authorId))
    .where(eq(submissions.id, id))
    .limit(1);
  if (!row) throw notFound();

  const record = await db
    .select({ status: submissions.status, n: count() })
    .from(submissions)
    .where(eq(submissions.authorId, row.authorId))
    .groupBy(submissions.status);
  const of = (s: string) => record.find((r) => r.status === s)?.n ?? 0;

  const actor = alias(users, "actor");
  const history = await db
    .select({
      id: moderationActions.id,
      action: moderationActions.action,
      reason: moderationActions.reason,
      at: moderationActions.createdAt,
      actor: actor.displayName,
    })
    .from(moderationActions)
    .innerJoin(actor, eq(actor.id, moderationActions.actorId))
    .where(and(eq(moderationActions.targetType, "submission"), eq(moderationActions.targetId, id)))
    .orderBy(desc(moderationActions.createdAt));

  const tagNames = (await tagsFor([id])).get(id) ?? [];
  return {
    ...toItem(row, tagNames, moderatorId),
    description: row.description,
    imageUrl: imageUrl(row.snapshotImageId),
    author: {
      id: row.authorId,
      displayName: row.authorName,
      joinedAt: row.joinedAt,
      approved: of("approved"),
      rejected: of("rejected"),
      total: record.reduce((sum, r) => sum + r.n, 0),
    },
    history,
  };
}

/**
 * Approve, reject, or unpublish. The status change is a conditional UPDATE (it only matches while
 * the submission is still in the expected state), so a decision racing a withdrawal or another
 * moderator changes nothing and reports a conflict. The audit row shares the transaction.
 */
export async function decide(
  moderatorId: string,
  id: string,
  action: DecisionAction,
  reason: string | null,
  opts: { reportId?: string } = {},
): Promise<{ submission: ReviewDetail; next: string | null }> {
  const { from, to } = TARGET[action];
  // The author is told why, so a rejection or takedown without a reason is never recorded.
  if (action !== "approve" && !reason?.trim()) throw new HttpError(422, "reason_required", "Give a reason.");

  const [current] = await db
    .select({ status: submissions.status, authorId: submissions.authorId })
    .from(submissions)
    .where(eq(submissions.id, id))
    .limit(1);
  if (!current) throw notFound();

  // Moderators don't rule on their own work (they can withdraw it, like anyone else). Taking
  // their own approved work down is harmless, so that one is allowed.
  if (action !== "unpublish" && !canDecide(current.authorId, moderatorId)) {
    throw new HttpError(403, "self_review", "You can't review your own submission. Ask another moderator.");
  }
  try {
    assertTransition(current.status, to);
  } catch {
    // Usually a moderator acting on a stale page after someone else decided.
    throw new HttpError(409, "invalid_transition", `This submission is already ${current.status}, so that action no longer applies.`);
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    const changes =
      action === "approve"
        ? { status: to, decidedBy: moderatorId, decidedAt: now, publishedAt: now, statusReason: null }
        : action === "reject"
          ? { status: to, decidedBy: moderatorId, decidedAt: now, statusReason: reason }
          : { status: to, statusReason: reason }; // keeps who approved it; the audit row records who pulled it

    const updated = await tx
      .update(submissions)
      .set(changes)
      .where(and(eq(submissions.id, id), eq(submissions.status, from)))
      .returning({ id: submissions.id });
    if (updated.length === 0) {
      throw new HttpError(409, "invalid_transition", "This submission was just changed by someone else. Refresh to see its status.");
    }

    await tx.insert(moderationActions).values({
      actorId: moderatorId,
      action,
      targetType: "submission",
      targetId: id,
      reportId: opts.reportId ?? null,
      reason,
      beforeAfter: { status: { from, to } },
    });

    // Taking work down settles every open report about it, so none lingers in the queue.
    if (action === "unpublish") {
      await tx
        .update(reports)
        .set({ status: "actioned", resolvedAt: now })
        .where(and(eq(reports.submissionId, id), eq(reports.status, "open")));
    }
  });

  return { submission: await getReviewDetail(moderatorId, id), next: await nextPending(moderatorId, id) };
}

export interface LogEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  reason: string | null;
  at: Date;
  actor: { id: string; displayName: string };
}

/** The audit trail, newest first. Read-only: nothing here edits or deletes entries. */
export async function listLog(
  options: { action?: DecisionAction | "remove_comment" | "dismiss_report"; limit?: number; offset?: number } = {},
): Promise<{ items: LogEntry[]; total: number }> {
  const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  // Moderators see moderation decisions only. Role changes, suspensions and catalogue edits are
  // admin business and appear only in the admin audit log.
  const where = and(
    inArray(moderationActions.action, ["approve", "reject", "unpublish", "remove_comment", "dismiss_report"]),
    options.action ? eq(moderationActions.action, options.action) : undefined,
  );

  const [totalRow] = await db.select({ n: count() }).from(moderationActions).where(where);
  const rows = await db
    .select({
      id: moderationActions.id,
      action: moderationActions.action,
      targetType: moderationActions.targetType,
      targetId: moderationActions.targetId,
      reason: moderationActions.reason,
      at: moderationActions.createdAt,
      actorId: users.id,
      actorName: users.displayName,
    })
    .from(moderationActions)
    .innerJoin(users, eq(users.id, moderationActions.actorId))
    .where(where)
    .orderBy(desc(moderationActions.createdAt), desc(moderationActions.id))
    .limit(limit)
    .offset(Math.max(0, options.offset ?? 0));

  return {
    items: rows.map((r) => ({
      id: r.id,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: r.reason,
      at: r.at,
      actor: { id: r.actorId, displayName: r.actorName },
    })),
    total: totalRow?.n ?? 0,
  };
}
