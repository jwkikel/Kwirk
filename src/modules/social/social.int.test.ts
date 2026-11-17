import { and, eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { comments, likes, moderationActions, reports, submissions, users } from "@/db/schema";
import { emptyDocument } from "@/editor/document";
import { createSubmission } from "@/modules/gallery/submissions";
import { saveImage } from "@/modules/images/service";
import { decide } from "@/modules/moderation/service";
import { actionReport, dismissReport, getReportDetail, listReports, removeCommentAsModerator } from "@/modules/moderation/reports";
import { createProject } from "@/modules/projects/service";
import {
  deleteOwnComment,
  hasLiked,
  likeSubmission,
  listComments,
  postComment,
  reportComment,
  reportSubmission,
  unlikeSubmission,
} from "./service";

const png = (r = 200) =>
  sharp({ create: { width: 200, height: 120, channels: 3, background: { r, g: 40, b: 40 } } }).png().toBuffer();
const reject = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { status?: number; code?: string });

let n = 0;
async function makeUser(role: "user" | "moderator" | "admin" = "user") {
  n += 1;
  const [u] = await db
    .insert(users)
    .values({ email: `s${n}@example.com`, displayName: `social_${n}`, passwordHash: "x", role })
    .returning({ id: users.id, displayName: users.displayName });
  return u!;
}

async function pending(authorId: string, title = "A fine piece") {
  const image = await saveImage(authorId, await png());
  const project = await createProject(authorId, { sourceImageId: image.id, document: emptyDocument(200, 120) });
  return createSubmission(authorId, project.id, { title, description: "", tags: [] }, await png(90));
}

/** A published submission (approved through the real moderation path) plus a moderator. */
async function published() {
  const author = await makeUser();
  const mod = await makeUser("moderator");
  const sub = await pending(author.id);
  await decide(mod.id, sub.id, "approve", null);
  return { author, mod, sub };
}

const row = async (id: string) => (await db.select().from(submissions).where(eq(submissions.id, id)))[0]!;
const likeRows = async (id: string) => (await db.select().from(likes).where(eq(likes.submissionId, id))).length;
const audit = (targetId: string) => db.select().from(moderationActions).where(eq(moderationActions.targetId, targetId));
const reportRow = async (id: string) => (await db.select().from(reports).where(eq(reports.id, id)))[0]!;

beforeAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});
afterAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});

describe("likes", () => {
  it("counts a like once and is idempotent in both directions", async () => {
    const { sub } = await published();
    const fan = await makeUser();

    expect(await likeSubmission(fan.id, sub.id)).toEqual({ liked: true, likeCount: 1 });
    expect(await likeSubmission(fan.id, sub.id)).toEqual({ liked: true, likeCount: 1 });
    expect(await hasLiked(fan.id, sub.id)).toBe(true);

    expect(await unlikeSubmission(fan.id, sub.id)).toEqual({ liked: false, likeCount: 0 });
    expect(await unlikeSubmission(fan.id, sub.id)).toEqual({ liked: false, likeCount: 0 });
    expect(await hasLiked(fan.id, sub.id)).toBe(false);
  });

  it("keeps the count exact when many people (and one person repeatedly) like at once", async () => {
    const { sub } = await published();
    const fans = await Promise.all(Array.from({ length: 10 }, () => makeUser()));
    await Promise.all([
      ...fans.map((f) => likeSubmission(f.id, sub.id)),
      ...Array.from({ length: 5 }, () => likeSubmission(fans[0]!.id, sub.id)), // duplicates
    ]);
    expect((await row(sub.id)).likeCount).toBe(10);
    expect(await likeRows(sub.id)).toBe(10);

    await Promise.all(fans.slice(0, 6).flatMap((f) => [unlikeSubmission(f.id, sub.id), unlikeSubmission(f.id, sub.id)]));
    expect((await row(sub.id)).likeCount).toBe(4);
    expect(await likeRows(sub.id)).toBe(4);
  });

  it("is a plain 404 for anything that isn't public, and records nothing", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const fan = await makeUser();
    const waiting = await pending(author.id);
    const rejected = await pending(author.id);
    await decide(mod.id, rejected.id, "reject", "no");
    const taken = await pending(author.id);
    await decide(mod.id, taken.id, "approve", null);
    await decide(mod.id, taken.id, "unpublish", "gone");

    for (const id of [waiting.id, rejected.id, taken.id, "00000000-0000-4000-8000-000000000009"]) {
      expect(await reject(likeSubmission(fan.id, id))).toMatchObject({ status: 404 });
      expect(await reject(unlikeSubmission(fan.id, id))).toMatchObject({ status: 404 });
    }
    expect(await likeRows(waiting.id)).toBe(0);
    expect(await likeRows(taken.id)).toBe(0);
  });
});

describe("comments", () => {
  it("posts, counts, lists oldest first, and flags the viewer's own", async () => {
    const { sub } = await published();
    const a = await makeUser();
    const b = await makeUser();

    const first = await postComment(a.id, sub.id, "First!");
    expect(first.commentCount).toBe(1);
    expect(first.comment).toMatchObject({ body: "First!", status: "visible", mine: true, author: { displayName: a.displayName } });
    await postComment(b.id, sub.id, "Second");
    await postComment(a.id, sub.id, "Third");

    const asB = await listComments(sub.id, b.id);
    expect(asB.items.map((c) => c.body)).toEqual(["First!", "Second", "Third"]);
    expect(asB.items.map((c) => c.mine)).toEqual([false, true, false]);
    expect(asB.total).toBe(3);
    expect((await listComments(sub.id, null)).items.every((c) => !c.mine)).toBe(true);
    // Never leaks an author id.
    expect(JSON.stringify(asB)).not.toContain(a.id);

    expect((await listComments(sub.id, null, { limit: 1, offset: 1 })).items.map((c) => c.body)).toEqual(["Second"]);
    expect((await row(sub.id)).commentCount).toBe(3);
  });

  it("turns a deleted comment into a tombstone whose text is never served", async () => {
    const { sub } = await published();
    const a = await makeUser();
    const { comment } = await postComment(a.id, sub.id, "secret words");

    expect(await deleteOwnComment(a.id, comment.id)).toEqual({ commentCount: 0 });
    const page = await listComments(sub.id, a.id);
    expect(page.items).toHaveLength(1); // still there, as a tombstone
    expect(page.items[0]).toMatchObject({ status: "removed", body: null, removedBy: "author" });
    expect(JSON.stringify(page)).not.toContain("secret words");
    // Deleting again is harmless and does not push the count below the truth.
    expect(await deleteOwnComment(a.id, comment.id)).toEqual({ commentCount: 0 });
  });

  it("only lets the author delete their own, and says 404 otherwise", async () => {
    const { sub } = await published();
    const a = await makeUser();
    const other = await makeUser();
    const { comment } = await postComment(a.id, sub.id, "mine");
    expect(await reject(deleteOwnComment(other.id, comment.id))).toMatchObject({ status: 404 });
    expect(await reject(deleteOwnComment(other.id, "00000000-0000-4000-8000-000000000008"))).toMatchObject({ status: 404 });
    expect((await listComments(sub.id, null)).items[0]!.status).toBe("visible");
    expect((await row(sub.id)).commentCount).toBe(1);
  });

  it("decrements the count once when removals race", async () => {
    const { sub } = await published();
    const a = await makeUser();
    const keep = await postComment(a.id, sub.id, "stays");
    const gone = await postComment(a.id, sub.id, "goes");
    await Promise.all(Array.from({ length: 6 }, () => deleteOwnComment(a.id, gone.comment.id)));
    expect((await row(sub.id)).commentCount).toBe(1);
    expect(keep.comment.status).toBe("visible");
  });

  it("refuses to comment on, or list comments of, anything not public", async () => {
    const author = await makeUser();
    const waiting = await pending(author.id);
    const a = await makeUser();
    expect(await reject(postComment(a.id, waiting.id, "hello"))).toMatchObject({ status: 404 });
    expect(await reject(listComments(waiting.id, null))).toMatchObject({ status: 404 });
    expect(await db.select().from(comments).where(eq(comments.submissionId, waiting.id))).toHaveLength(0);
  });

  it("stores plain text exactly, and the database enforces the length limits", async () => {
    const { sub } = await published();
    const a = await makeUser();
    const nasty = `<script>alert(1)</script> & "quotes" 'single' ${"é".repeat(10)}`;
    expect((await postComment(a.id, sub.id, nasty)).comment.body).toBe(nasty);
    await expect(db.insert(comments).values({ submissionId: sub.id, authorId: a.id, body: "" })).rejects.toThrow();
    await expect(db.insert(comments).values({ submissionId: sub.id, authorId: a.id, body: "x".repeat(1001) })).rejects.toThrow();
  });

  it("keeps the tombstone state consistent (a removed comment must have a removal time)", async () => {
    const { sub } = await published();
    const a = await makeUser();
    const { comment } = await postComment(a.id, sub.id, "hi");
    await expect(db.update(comments).set({ status: "removed" }).where(eq(comments.id, comment.id))).rejects.toThrow();
  });
});

describe("reporting", () => {
  it("records a report, and refuses a second from the same person", async () => {
    const { sub } = await published();
    const r1 = await makeUser();
    const r2 = await makeUser();
    const first = await reportSubmission(r1.id, sub.id, { category: "spam", note: "ads" });
    expect(await reportRow(first.id)).toMatchObject({ status: "open", category: "spam", note: "ads", submissionId: sub.id });
    expect(await reject(reportSubmission(r1.id, sub.id, { category: "other", note: "" }))).toMatchObject({ status: 409, code: "already_reported" });
    await reportSubmission(r2.id, sub.id, { category: "copyright", note: "" }); // someone else may
    expect(await db.select().from(reports).where(eq(reports.submissionId, sub.id))).toHaveLength(2);
  });

  it("simultaneous duplicate reports leave exactly one", async () => {
    const { sub } = await published();
    const r = await makeUser();
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => reportSubmission(r.id, sub.id, { category: "spam", note: "" })));
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(reports).where(eq(reports.reporterId, r.id))).toHaveLength(1);
  });

  it("is a 404 for work or comments that aren't public (nothing about them is revealed)", async () => {
    const { author, mod, sub } = await published();
    const r = await makeUser();
    const waiting = await pending(author.id);
    const { comment } = await postComment(r.id, sub.id, "visible one");
    const removed = await postComment(r.id, sub.id, "removed one");
    await deleteOwnComment(r.id, removed.comment.id);

    expect(await reject(reportSubmission(r.id, waiting.id, { category: "spam", note: "" }))).toMatchObject({ status: 404 });
    expect(await reject(reportComment(r.id, removed.comment.id, { category: "spam", note: "" }))).toMatchObject({ status: 404 });
    expect(await reject(reportComment(r.id, "00000000-0000-4000-8000-000000000007", { category: "spam", note: "" }))).toMatchObject({ status: 404 });

    // Once the submission is taken down, its comments can't be reported either.
    await decide(mod.id, sub.id, "unpublish", "gone");
    expect(await reject(reportComment(r.id, comment.id, { category: "spam", note: "" }))).toMatchObject({ status: 404 });
    expect(await reject(reportSubmission(r.id, sub.id, { category: "spam", note: "" }))).toMatchObject({ status: 404 });
    expect(await db.select().from(reports).where(eq(reports.reporterId, r.id))).toHaveLength(0);
  });
});

describe("moderating reports", () => {
  it("lists open reports oldest first with the target and how many others are open", async () => {
    await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
    const { sub, mod } = await published();
    const r1 = await makeUser();
    const r2 = await makeUser();
    const a = await makeUser();
    const { comment } = await postComment(a.id, sub.id, "a rude comment");
    await reportSubmission(r1.id, sub.id, { category: "spam", note: "one" });
    await reportSubmission(r2.id, sub.id, { category: "other", note: "two" });
    await reportComment(r1.id, comment.id, { category: "inappropriate", note: "" });

    const queue = await listReports({ status: "open" });
    expect(queue.total).toBe(3);
    expect(queue.items.map((i) => i.note)).toEqual(["one", "two", ""]);
    expect(queue.items[0]).toMatchObject({ otherOpen: 1, target: { type: "submission", id: sub.id }, reporter: { displayName: r1.displayName } });
    expect(queue.items[2]!.target).toMatchObject({ type: "comment", body: "a rude comment", authorName: a.displayName });

    const detail = await getReportDetail(queue.items[0]!.id);
    expect(detail.others.map((o) => o.note)).toEqual(["two"]);
    expect(mod.id).toBeTruthy();
  });

  it("dismisses a report: settled, audited, and the work stays up", async () => {
    const { sub, mod } = await published();
    const r = await makeUser();
    const { id } = await reportSubmission(r.id, sub.id, { category: "other", note: "meh" });

    const res = await dismissReport(mod.id, id, "Looks fine");
    expect(res.report.status).toBe("dismissed");
    expect(await reportRow(id)).toMatchObject({ status: "dismissed" });
    expect((await reportRow(id)).resolvedAt).toBeInstanceOf(Date);
    expect((await row(sub.id)).status).toBe("approved");
    const a = (await audit(id))[0]!;
    expect(a).toMatchObject({ action: "dismiss_report", targetType: "report", actorId: mod.id, reason: "Looks fine", reportId: id });

    expect(await reject(dismissReport(mod.id, id, null))).toMatchObject({ status: 409, code: "invalid_transition" });
    expect(await audit(id)).toHaveLength(1);
  });

  it("unpublishing via a report takes the work down and settles every open report on it", async () => {
    const { sub, mod } = await published();
    const [r1, r2, r3] = await Promise.all([makeUser(), makeUser(), makeUser()]);
    const first = await reportSubmission(r1.id, sub.id, { category: "copyright", note: "" });
    const second = await reportSubmission(r2.id, sub.id, { category: "spam", note: "" });
    const dismissed = await reportSubmission(r3.id, sub.id, { category: "other", note: "" });
    await dismissReport(mod.id, dismissed.id, null);

    await actionReport(mod.id, first.id, "unpublish_submission", "Copyright claim upheld");

    expect((await row(sub.id)).status).toBe("unpublished");
    expect((await reportRow(first.id)).status).toBe("actioned");
    expect((await reportRow(second.id)).status).toBe("actioned"); // settled together
    expect((await reportRow(dismissed.id)).status).toBe("dismissed"); // earlier decision untouched
    const unpub = (await audit(sub.id)).find((a) => a.action === "unpublish")!;
    expect(unpub).toMatchObject({ actorId: mod.id, reportId: first.id, reason: "Copyright claim upheld" });
  });

  it("removing a comment via a report tombstones it, fixes the count, and settles its reports", async () => {
    const { sub, mod } = await published();
    const a = await makeUser();
    const [r1, r2] = await Promise.all([makeUser(), makeUser()]);
    const { comment } = await postComment(a.id, sub.id, "abusive text");
    await postComment(a.id, sub.id, "fine text");
    const first = await reportComment(r1.id, comment.id, { category: "inappropriate", note: "" });
    const second = await reportComment(r2.id, comment.id, { category: "spam", note: "" });

    await actionReport(mod.id, first.id, "remove_comment", "Abusive");

    const page = await listComments(sub.id, null);
    expect(page.items[0]).toMatchObject({ status: "removed", body: null, removedBy: "moderator" });
    expect(JSON.stringify(page)).not.toContain("abusive text");
    expect(page.commentCount).toBe(1);
    expect((await reportRow(first.id)).status).toBe("actioned");
    expect((await reportRow(second.id)).status).toBe("actioned");
    expect((await audit(comment.id))[0]).toMatchObject({ action: "remove_comment", targetType: "comment", actorId: mod.id, reportId: first.id, reason: "Abusive" });
    // The moderator can still read what was said (the public API cannot).
    expect((await getReportDetail(first.id)).target).toMatchObject({ type: "comment", status: "removed", body: "abusive text" });
  });

  it("rejects an effect that doesn't fit the target, a missing reason, and an already-settled report", async () => {
    const { sub, mod } = await published();
    const a = await makeUser();
    const r = await makeUser();
    const { comment } = await postComment(a.id, sub.id, "hello");
    const onSub = await reportSubmission(r.id, sub.id, { category: "spam", note: "" });
    const onComment = await reportComment(r.id, comment.id, { category: "spam", note: "" });

    expect(await reject(actionReport(mod.id, onSub.id, "remove_comment", "x"))).toMatchObject({ status: 422, code: "wrong_effect" });
    expect(await reject(actionReport(mod.id, onComment.id, "unpublish_submission", "x"))).toMatchObject({ status: 422, code: "wrong_effect" });
    expect(await reject(actionReport(mod.id, onSub.id, "unpublish_submission", "  "))).toMatchObject({ status: 422, code: "reason_required" });
    expect((await row(sub.id)).status).toBe("approved");
    expect(await audit(onSub.id)).toHaveLength(0);

    await actionReport(mod.id, onComment.id, "remove_comment", "ok");
    expect(await reject(actionReport(mod.id, onComment.id, "remove_comment", "again"))).toMatchObject({ status: 409 });
    expect(await reject(actionReport(mod.id, "00000000-0000-4000-8000-000000000006", "remove_comment", "x"))).toMatchObject({ status: 404 });
  });

  it("an author deleting their own reported comment settles its reports without a moderator", async () => {
    const { sub } = await published();
    const a = await makeUser();
    const r = await makeUser();
    const { comment } = await postComment(a.id, sub.id, "oops");
    const rep = await reportComment(r.id, comment.id, { category: "spam", note: "" });
    await deleteOwnComment(a.id, comment.id);
    expect(await reportRow(rep.id)).toMatchObject({ status: "dismissed" });
    expect(await audit(comment.id)).toHaveLength(0); // no moderator acted
  });

  it("moderators can remove a comment outside the report flow; two at once act once", async () => {
    const { sub, mod } = await published();
    const mod2 = await makeUser("moderator");
    const a = await makeUser();
    const { comment } = await postComment(a.id, sub.id, "offensive");

    expect(await reject(removeCommentAsModerator(mod.id, comment.id, " "))).toMatchObject({ code: "reason_required" });
    const results = await Promise.allSettled([
      removeCommentAsModerator(mod.id, comment.id, "Offensive"),
      removeCommentAsModerator(mod2.id, comment.id, "Offensive"),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await audit(comment.id)).toHaveLength(1);
    expect((await row(sub.id)).commentCount).toBe(0);
    expect(await reject(removeCommentAsModerator(mod.id, "00000000-0000-4000-8000-000000000005", "x"))).toMatchObject({ status: 404 });
  });

  it("keeps a dismissal's log entry, linked to its report", async () => {
    const { sub, mod } = await published();
    const r = await makeUser();
    const rep = await reportSubmission(r.id, sub.id, { category: "spam", note: "" });
    await dismissReport(mod.id, rep.id, null);
    const kept = await db
      .select()
      .from(moderationActions)
      .where(and(eq(moderationActions.targetType, "report"), eq(moderationActions.targetId, rep.id)));
    expect(kept).toHaveLength(1);
  });
});
