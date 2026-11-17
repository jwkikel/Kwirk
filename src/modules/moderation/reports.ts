import { and, asc, count, desc, eq, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { comments, moderationActions, reports, submissions, users } from "@/db/schema";
import { HttpError } from "@/lib/authz";
import { imageUrl } from "@/modules/images/service";
import { removeComment } from "@/modules/social/service";
import { decide } from "./service";

// Moderator handling of reports and comments. As with submissions, every decision is one
// transaction: the change, the settled reports, and the audit row stand or fall together.

export type ReportStatus = "open" | "dismissed" | "actioned";
export type ReportEffect = "remove_comment" | "unpublish_submission";

export type ReportTarget =
  | { type: "submission"; id: string; title: string; status: string; imageUrl: string; authorName: string }
  | {
      type: "comment";
      id: string;
      /** Moderators can read a removed comment's text; the public API never serves it. */
      body: string;
      status: "visible" | "removed";
      authorName: string;
      submissionId: string;
      submissionTitle: string;
    };

export interface ReportItem {
  id: string;
  category: string;
  note: string;
  status: ReportStatus;
  createdAt: Date;
  resolvedAt: Date | null;
  reporter: { displayName: string };
  target: ReportTarget;
  /** Other open reports about the same target. */
  otherOpen: number;
}

export interface ReportDetail extends ReportItem {
  others: Array<{ id: string; category: string; note: string; status: ReportStatus; createdAt: Date; reporter: string }>;
  history: Array<{ id: string; action: string; reason: string | null; at: Date; actor: string }>;
}

const notFound = () => new HttpError(404, "not_found", "Report not found.");
const excerpt = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n)}…` : s);

const reporter = alias(users, "reporter");
const subAuthor = alias(users, "sub_author");
const commentAuthor = alias(users, "comment_author");
const commentSub = alias(submissions, "comment_sub");

const SELECT = {
  id: reports.id,
  category: reports.category,
  note: reports.note,
  status: reports.status,
  createdAt: reports.createdAt,
  resolvedAt: reports.resolvedAt,
  reporterName: reporter.displayName,
  submissionId: reports.submissionId,
  commentId: reports.commentId,
  subTitle: submissions.title,
  subStatus: submissions.status,
  subImage: submissions.snapshotImageId,
  subAuthorName: subAuthor.displayName,
  commentBody: comments.body,
  commentStatus: comments.status,
  commentAuthorName: commentAuthor.displayName,
  commentSubmissionId: comments.submissionId,
  commentSubTitle: commentSub.title,
};

const from = () =>
  db
    .select(SELECT)
    .from(reports)
    .innerJoin(reporter, eq(reporter.id, reports.reporterId))
    .leftJoin(submissions, eq(submissions.id, reports.submissionId))
    .leftJoin(subAuthor, eq(subAuthor.id, submissions.authorId))
    .leftJoin(comments, eq(comments.id, reports.commentId))
    .leftJoin(commentAuthor, eq(commentAuthor.id, comments.authorId))
    .leftJoin(commentSub, eq(commentSub.id, comments.submissionId));

type Row = Awaited<ReturnType<ReturnType<typeof from>["limit"]>>[number];

function toTarget(r: Row, full: boolean): ReportTarget {
  if (r.submissionId) {
    return {
      type: "submission",
      id: r.submissionId,
      title: r.subTitle ?? "",
      status: r.subStatus ?? "",
      imageUrl: imageUrl(r.subImage ?? ""),
      authorName: r.subAuthorName ?? "",
    };
  }
  return {
    type: "comment",
    id: r.commentId!,
    body: full ? (r.commentBody ?? "") : excerpt(r.commentBody ?? ""),
    status: (r.commentStatus ?? "visible") as "visible" | "removed",
    authorName: r.commentAuthorName ?? "",
    submissionId: r.commentSubmissionId ?? "",
    submissionTitle: r.commentSubTitle ?? "",
  };
}

async function openCounts(rows: Row[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  for (const r of rows) {
    const key = (r.submissionId ?? r.commentId)!;
    if (map.has(key)) continue;
    const [c] = await db
      .select({ n: count() })
      .from(reports)
      .where(and(eq(reports.status, "open"), r.submissionId ? eq(reports.submissionId, r.submissionId) : eq(reports.commentId, r.commentId!)));
    map.set(key, c?.n ?? 0);
  }
  return map;
}

function toItem(r: Row, openOnTarget: number, full = false): ReportItem {
  return {
    id: r.id,
    category: r.category,
    note: r.note,
    status: r.status,
    createdAt: r.createdAt,
    resolvedAt: r.resolvedAt,
    reporter: { displayName: r.reporterName },
    target: toTarget(r, full),
    otherOpen: Math.max(0, openOnTarget - (r.status === "open" ? 1 : 0)),
  };
}

export async function countOpenReports(): Promise<number> {
  const [row] = await db.select({ n: count() }).from(reports).where(eq(reports.status, "open"));
  return row?.n ?? 0;
}

/** Oldest first while open (so nobody waits behind newer reports); newest first once resolved. */
export async function listReports(
  options: { status?: ReportStatus; limit?: number; offset?: number } = {},
): Promise<{ items: ReportItem[]; total: number }> {
  const status = options.status ?? "open";
  const limit = Math.min(100, Math.max(1, options.limit ?? 25));
  const [totalRow] = await db.select({ n: count() }).from(reports).where(eq(reports.status, status));
  const rows = await from()
    .where(eq(reports.status, status))
    .orderBy(...(status === "open" ? [asc(reports.createdAt), asc(reports.id)] : [desc(reports.resolvedAt), desc(reports.id)]))
    .limit(limit)
    .offset(Math.max(0, options.offset ?? 0));
  const counts = await openCounts(rows);
  return { items: rows.map((r) => toItem(r, counts.get((r.submissionId ?? r.commentId)!) ?? 0)), total: totalRow?.n ?? 0 };
}

export async function nextOpenReport(exceptId?: string): Promise<string | null> {
  const [row] = await db
    .select({ id: reports.id })
    .from(reports)
    .where(and(eq(reports.status, "open"), exceptId ? ne(reports.id, exceptId) : undefined))
    .orderBy(asc(reports.createdAt), asc(reports.id))
    .limit(1);
  return row?.id ?? null;
}

export async function getReportDetail(id: string): Promise<ReportDetail> {
  const [row] = await from().where(eq(reports.id, id)).limit(1);
  if (!row) throw notFound();
  const targetCond = row.submissionId ? eq(reports.submissionId, row.submissionId) : eq(reports.commentId, row.commentId!);
  const counts = await openCounts([row]);

  const othersRows = await db
    .select({
      id: reports.id,
      category: reports.category,
      note: reports.note,
      status: reports.status,
      createdAt: reports.createdAt,
      reporter: users.displayName,
    })
    .from(reports)
    .innerJoin(users, eq(users.id, reports.reporterId))
    .where(and(targetCond, ne(reports.id, id)))
    .orderBy(asc(reports.createdAt));

  const actor = alias(users, "actor");
  const targetId = (row.submissionId ?? row.commentId)!;
  const history = await db
    .select({ id: moderationActions.id, action: moderationActions.action, reason: moderationActions.reason, at: moderationActions.createdAt, actor: actor.displayName })
    .from(moderationActions)
    .innerJoin(actor, eq(actor.id, moderationActions.actorId))
    .where(and(eq(moderationActions.targetId, targetId)))
    .orderBy(desc(moderationActions.createdAt));

  return { ...toItem(row, counts.get(targetId) ?? 0, true), others: othersRows, history };
}

/** Dismiss a report (no action taken). `open → dismissed`. */
export async function dismissReport(moderatorId: string, id: string, reason: string | null) {
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(reports)
      .set({ status: "dismissed", resolvedAt: new Date() })
      .where(and(eq(reports.id, id), eq(reports.status, "open")))
      .returning({ id: reports.id });
    if (updated.length === 0) {
      const [exists] = await tx.select({ s: reports.status }).from(reports).where(eq(reports.id, id));
      if (!exists) throw notFound();
      throw new HttpError(409, "invalid_transition", `This report is already ${exists.s}.`);
    }
    await tx.insert(moderationActions).values({
      actorId: moderatorId,
      action: "dismiss_report",
      targetType: "report",
      targetId: id,
      reportId: id,
      reason,
      beforeAfter: { status: { from: "open", to: "dismissed" } },
    });
  });
  return { report: await getReportDetail(id), next: await nextOpenReport(id) };
}

/** Remove a comment as a moderator, optionally on behalf of a report. Returns false if already removed. */
async function moderatorRemoveComment(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  moderatorId: string,
  commentId: string,
  reason: string,
  reportId?: string,
): Promise<void> {
  const result = await removeComment(tx, commentId, moderatorId, "actioned");
  if (!result.removed) throw new HttpError(409, "invalid_transition", "This comment has already been removed.");
  await tx.insert(moderationActions).values({
    actorId: moderatorId,
    action: "remove_comment",
    targetType: "comment",
    targetId: commentId,
    reportId: reportId ?? null,
    reason,
    beforeAfter: { status: { from: "visible", to: "removed" } },
  });
}

/** Remove a comment outside the report flow. */
export async function removeCommentAsModerator(moderatorId: string, commentId: string, reason: string) {
  if (!reason.trim()) throw new HttpError(422, "reason_required", "Give a reason.");
  await db.transaction(async (tx) => {
    const [c] = await tx.select({ id: comments.id }).from(comments).where(eq(comments.id, commentId)).limit(1);
    if (!c) throw new HttpError(404, "not_found", "Comment not found.");
    await moderatorRemoveComment(tx, moderatorId, commentId, reason);
  });
  return { ok: true };
}

/** Act on a report: remove the comment, or unpublish the submission. The effect must fit the target. */
export async function actionReport(moderatorId: string, id: string, effect: ReportEffect, reason: string) {
  if (!reason.trim()) throw new HttpError(422, "reason_required", "Give a reason.");
  const [report] = await db
    .select({ status: reports.status, submissionId: reports.submissionId, commentId: reports.commentId })
    .from(reports)
    .where(eq(reports.id, id))
    .limit(1);
  if (!report) throw notFound();
  if (report.status !== "open") throw new HttpError(409, "invalid_transition", `This report is already ${report.status}.`);

  if (effect === "unpublish_submission") {
    if (!report.submissionId) throw new HttpError(422, "wrong_effect", "That action doesn't apply to a comment report.");
    // decide() unpublishes, writes the audit row (linked to this report), and settles every open report on the item.
    await decide(moderatorId, report.submissionId, "unpublish", reason, { reportId: id });
  } else {
    if (!report.commentId) throw new HttpError(422, "wrong_effect", "That action doesn't apply to a submission report.");
    const commentId = report.commentId;
    await db.transaction((tx) => moderatorRemoveComment(tx, moderatorId, commentId, reason, id));
  }
  return { report: await getReportDetail(id), next: await nextOpenReport(id) };
}
