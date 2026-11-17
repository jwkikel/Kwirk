import { and, eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { moderationActions, submissions, users } from "@/db/schema";
import { emptyDocument } from "@/editor/document";
import { getGalleryItem, listGallery } from "@/modules/gallery/public";
import { createSubmission, getMySubmission, withdrawSubmission } from "@/modules/gallery/submissions";
import { getImageForActor, saveImage } from "@/modules/images/service";
import { createProject } from "@/modules/projects/service";
import { decide, getReviewDetail, listLog, listQueue, moderationSummary, nextPending } from "./service";

const png = (r = 200) =>
  sharp({ create: { width: 200, height: 120, channels: 3, background: { r, g: 40, b: 40 } } }).png().toBuffer();

const reject = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { status?: number; code?: string });

let n = 0;
async function makeUser(role: "user" | "moderator" | "admin" = "user") {
  n += 1;
  const [u] = await db
    .insert(users)
    .values({ email: `m${n}@example.com`, displayName: `mod_test_${n}`, passwordHash: "x", role })
    .returning({ id: users.id, displayName: users.displayName });
  return u!;
}

/** A pending submission, created through the real service. */
async function pending(authorId: string, title = "A fine piece") {
  const image = await saveImage(authorId, await png());
  const project = await createProject(authorId, { sourceImageId: image.id, document: emptyDocument(200, 120) });
  return createSubmission(authorId, project.id, { title, description: "", tags: ["moderation-test"] }, await png(90));
}

const rowOf = async (id: string) => (await db.select().from(submissions).where(eq(submissions.id, id)))[0]!;
const auditFor = (id: string) =>
  db.select().from(moderationActions).where(and(eq(moderationActions.targetType, "submission"), eq(moderationActions.targetId, id)));
const everyone = { id: null, role: "guest" } as const;

beforeAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});
afterAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});

describe("approving", () => {
  it("publishes the work, records who decided, and writes one audit row", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const sub = await pending(author.id);

    // Not visible to anyone, including by image URL, until it is approved.
    expect(await getGalleryItem(sub.id)).toBeNull();
    const imageId = (await rowOf(sub.id)).snapshotImageId;
    expect(await getImageForActor(everyone, imageId)).toBeNull();

    const { submission, next } = await decide(mod.id, sub.id, "approve", null);
    expect(submission.status).toBe("approved");
    expect(next).toBeNull();

    const row = await rowOf(sub.id);
    expect(row).toMatchObject({ status: "approved", decidedBy: mod.id, statusReason: null });
    expect(row.publishedAt).toBeInstanceOf(Date);
    expect(row.decidedAt).toBeInstanceOf(Date);

    const audit = await auditFor(sub.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: mod.id, action: "approve", targetType: "submission", reason: null });
    expect(audit[0]!.beforeAfter).toEqual({ status: { from: "pending", to: "approved" } });

    // Now it is public, in the listing, on its own page, and as image bytes.
    expect((await getGalleryItem(sub.id))?.id).toBe(sub.id);
    expect((await listGallery({ sort: "newest", limit: 60 })).items.map((i) => i.id)).toContain(sub.id);
    expect((await getImageForActor(everyone, imageId))?.visibility).toBe("public");
  });

  it("admins can moderate too", async () => {
    const author = await makeUser();
    const admin = await makeUser("admin");
    const sub = await pending(author.id);
    expect((await decide(admin.id, sub.id, "approve", null)).submission.status).toBe("approved");
  });
});

describe("rejecting", () => {
  it("records the reason, which the author can see, and keeps the work private", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const sub = await pending(author.id);

    await decide(mod.id, sub.id, "reject", "Contains a watermark");

    expect(await getGalleryItem(sub.id)).toBeNull();
    const mine = await getMySubmission(author.id, sub.id);
    expect(mine).toMatchObject({ status: "rejected", statusReason: "Contains a watermark" });
    expect(mine.publishedAt).toBeNull();

    const audit = await auditFor(sub.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "reject", reason: "Contains a watermark", actorId: mod.id });
  });

  it("requires a reason, and records nothing without one", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const sub = await pending(author.id);

    for (const r of [null, "", "   "]) {
      expect(await reject(decide(mod.id, sub.id, "reject", r))).toMatchObject({ status: 422, code: "reason_required" });
    }
    expect((await rowOf(sub.id)).status).toBe("pending");
    expect(await auditFor(sub.id)).toHaveLength(0);
  });
});

describe("unpublishing", () => {
  it("takes approved work out of every public path and tells the author why", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const sub = await pending(author.id);
    await decide(mod.id, sub.id, "approve", null);
    const imageId = (await rowOf(sub.id)).snapshotImageId;
    expect((await getImageForActor(everyone, imageId))?.visibility).toBe("public");

    const other = await makeUser("moderator");
    await decide(other.id, sub.id, "unpublish", "Reported as copyrighted");

    expect(await getGalleryItem(sub.id)).toBeNull();
    expect((await listGallery({ sort: "newest", limit: 60 })).items.map((i) => i.id)).not.toContain(sub.id);
    expect(await getImageForActor(everyone, imageId)).toBeNull();
    expect(await getMySubmission(author.id, sub.id)).toMatchObject({ status: "unpublished", statusReason: "Reported as copyrighted" });
    // The original approver stays on record; the audit log says who pulled it.
    expect((await rowOf(sub.id)).decidedBy).toBe(mod.id);
    const actions = (await auditFor(sub.id)).map((a) => [a.action, a.actorId]);
    expect(actions).toEqual(expect.arrayContaining([["approve", mod.id], ["unpublish", other.id]]));
    expect(actions).toHaveLength(2);
  });

  it("requires a reason", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const sub = await pending(author.id);
    await decide(mod.id, sub.id, "approve", null);
    expect(await reject(decide(mod.id, sub.id, "unpublish", " "))).toMatchObject({ code: "reason_required" });
    expect((await rowOf(sub.id)).status).toBe("approved");
  });

  it("rolls back the status change when the audit row cannot be written", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const sub = await pending(author.id);
    await decide(mod.id, sub.id, "approve", null);

    // An actor that does not exist makes the audit insert fail (foreign key).
    const ghost = "00000000-0000-4000-8000-000000000001";
    expect(await reject(decide(ghost, sub.id, "unpublish", "x"))).toBeDefined();

    expect((await rowOf(sub.id)).status).toBe("approved"); // still live: no change without a record
    expect(await auditFor(sub.id)).toHaveLength(1); // just the approval
  });
});

describe("rules", () => {
  it("blocks moderators and admins from approving or rejecting their own work", async () => {
    const mod = await makeUser("moderator");
    const admin = await makeUser("admin");
    for (const who of [mod, admin]) {
      const sub = await pending(who.id);
      for (const action of ["approve", "reject"] as const) {
        expect(await reject(decide(who.id, sub.id, action, "x"))).toMatchObject({ status: 403, code: "self_review" });
      }
      expect(await rowOf(sub.id)).toMatchObject({ status: "pending", decidedBy: null });
      expect(await auditFor(sub.id)).toHaveLength(0);
    }
  });

  it("still lets a moderator withdraw their own pending work like anyone else", async () => {
    const mod = await makeUser("moderator");
    const sub = await pending(mod.id);
    expect((await withdrawSubmission(mod.id, sub.id)).status).toBe("withdrawn");
  });

  it("only allows the documented transitions, without writing audit rows for refusals", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");

    const approved = await pending(author.id);
    await decide(mod.id, approved.id, "approve", null);
    const rejected = await pending(author.id);
    await decide(mod.id, rejected.id, "reject", "no");
    const withdrawn = await pending(author.id);
    await withdrawSubmission(author.id, withdrawn.id);
    const waiting = await pending(author.id);

    const attempts: Array<[string, "approve" | "reject" | "unpublish"]> = [
      [approved.id, "approve"],
      [approved.id, "reject"],
      [rejected.id, "approve"],
      [rejected.id, "unpublish"],
      [withdrawn.id, "approve"],
      [withdrawn.id, "reject"],
      [waiting.id, "unpublish"],
    ];
    for (const [id, action] of attempts) {
      expect(await reject(decide(mod.id, id, action, "reason"))).toMatchObject({ status: 409, code: "invalid_transition" });
    }
    expect((await rowOf(rejected.id)).status).toBe("rejected");
    expect((await rowOf(withdrawn.id)).status).toBe("withdrawn");
    expect((await rowOf(waiting.id)).status).toBe("pending");
    expect(await auditFor(approved.id)).toHaveLength(1);
    expect(await auditFor(withdrawn.id)).toHaveLength(0);
    expect(await auditFor(waiting.id)).toHaveLength(0);
  });

  it("treats an unknown submission as not found", async () => {
    const mod = await makeUser("moderator");
    expect(await reject(decide(mod.id, "00000000-0000-4000-8000-000000000002", "approve", null))).toMatchObject({ status: 404 });
  });
});

describe("races", () => {
  it("many moderators approving at once: exactly one wins, the rest get a conflict, one audit row", async () => {
    const author = await makeUser();
    const mods = await Promise.all(Array.from({ length: 8 }, () => makeUser("moderator")));
    for (let round = 0; round < 3; round++) {
      const sub = await pending(author.id, `contested ${round}`);
      const results = await Promise.allSettled(mods.map((m) => decide(m.id, sub.id, "approve", null)));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results) {
        if (r.status === "rejected") expect(r.reason).toMatchObject({ status: 409, code: "invalid_transition" });
      }
      expect(await auditFor(sub.id)).toHaveLength(1);
    }
  });

  it("an approval racing a withdrawal leaves one consistent outcome", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    for (let i = 0; i < 4; i++) {
      const sub = await pending(author.id, `race ${i}`);
      const [d, w] = await Promise.allSettled([decide(mod.id, sub.id, "approve", null), withdrawSubmission(author.id, sub.id)]);
      expect([d.status, w.status].filter((s) => s === "fulfilled")).toHaveLength(1);

      const row = await rowOf(sub.id);
      const audit = await auditFor(sub.id);
      if (d.status === "fulfilled") {
        expect(row.status).toBe("approved");
        expect(audit).toHaveLength(1);
      } else {
        expect(row.status).toBe("withdrawn");
        expect(audit).toHaveLength(0); // nothing was approved, so nothing was logged
        expect(row.publishedAt).toBeNull();
      }
    }
  });
});

describe("queue", () => {
  it("lists pending work oldest first and flags the moderator's own", async () => {
    await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
    const mod = await makeUser("moderator");
    const author = await makeUser();
    const first = await pending(author.id, "first");
    const mine = await pending(mod.id, "mine");
    const third = await pending(author.id, "third");

    const queue = await listQueue(mod.id);
    expect(queue.items.map((i) => i.id)).toEqual([first.id, mine.id, third.id]);
    expect(queue.items.map((i) => i.isOwn)).toEqual([false, true, false]);
    expect(queue.items[0]!.author.displayName).toBe(author.displayName);
    expect(queue.total).toBe(3);
    expect(await moderationSummary()).toMatchObject({ pending: 3 });

    // "Next" skips the current item and anything the moderator may not review.
    expect(await nextPending(mod.id)).toBe(first.id);
    expect(await nextPending(mod.id, first.id)).toBe(third.id);
    expect(await nextPending(mod.id, third.id)).toBe(first.id);
    expect(await nextPending(author.id)).toBe(mine.id);

    const decided = await decide(mod.id, first.id, "approve", null);
    expect(decided.next).toBe(third.id);
    expect((await listQueue(mod.id, { status: "pending" })).items.map((i) => i.id)).toEqual([mine.id, third.id]);
    expect((await listQueue(mod.id, { status: "approved" })).items.map((i) => i.id)).toEqual([first.id]);
  });

  it("shows the author's record and the decisions already made", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const rejected = await pending(author.id);
    await decide(mod.id, rejected.id, "reject", "blurry");
    const sub = await pending(author.id);

    const detail = await getReviewDetail(mod.id, sub.id);
    expect(detail.author).toMatchObject({ id: author.id, total: 2, rejected: 1, approved: 0 });
    expect(detail.history).toEqual([]);
    expect(detail.tags).toEqual(["moderation-test"]);

    const past = await getReviewDetail(mod.id, rejected.id);
    expect(past.history).toHaveLength(1);
    expect(past.history[0]).toMatchObject({ action: "reject", reason: "blurry", actor: mod.displayName });
  });
});

describe("log", () => {
  it("lists decisions newest first and filters by action", async () => {
    await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const a = await pending(author.id);
    const b = await pending(author.id);
    await decide(mod.id, a.id, "approve", null);
    await decide(mod.id, b.id, "reject", "nope");

    const all = await listLog();
    expect(all.total).toBe(2);
    expect(all.items.map((i) => i.action)).toEqual(["reject", "approve"]);
    expect(all.items[0]).toMatchObject({ targetId: b.id, reason: "nope", actor: { id: mod.id } });
    expect((await listLog({ action: "approve" })).items.map((i) => i.targetId)).toEqual([a.id]);
  });

  it("keeps entries after the submission is gone", async () => {
    const author = await makeUser();
    const mod = await makeUser("moderator");
    const sub = await pending(author.id);
    await decide(mod.id, sub.id, "approve", null);
    await db.delete(submissions).where(eq(submissions.id, sub.id));
    expect((await auditFor(sub.id)).length).toBe(1);
  });
});
