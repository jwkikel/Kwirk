import { eq, inArray, or, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { comments, likes, moderationActions, projects, reports, storedImages, submissions, users } from "@/db/schema";
import { emptyDocument } from "@/editor/document";
import { getGalleryItem, listGallery } from "@/modules/gallery/public";
import { createSubmission } from "@/modules/gallery/submissions";
import { getStorage } from "@/modules/images/storage";
import { saveImage } from "@/modules/images/service";
import { runMaintenance } from "@/modules/maintenance/service";
import { dismissReport } from "@/modules/moderation/reports";
import { decide } from "@/modules/moderation/service";
import { createProject } from "@/modules/projects/service";
import { likeSubmission, postComment, reportComment, reportSubmission } from "@/modules/social/service";
import { eraseUserContent } from "./erase";
import { deleteAccount, registerUser } from "./service";

const PW = "correct-horse-battery";
const png = (r: number) => sharp({ create: { width: 200, height: 120, channels: 3, background: { r, g: 40, b: 40 } } }).png().toBuffer();

let n = 0;
async function account(role?: "moderator") {
  n += 1;
  const { user } = await registerUser({ email: `erase${n}@example.com`, displayName: `erase_user_${n}`, password: PW });
  if (role) await db.update(users).set({ role }).where(eq(users.id, user.id));
  return user;
}

async function work(authorId: string, title: string) {
  const image = await saveImage(authorId, await png(30 + n));
  n += 1;
  const project = await createProject(authorId, { sourceImageId: image.id, document: emptyDocument(200, 120) });
  return createSubmission(authorId, project.id, { title, description: "", tags: [] }, await png(80 + n));
}

const subRow = async (id: string) => (await db.select().from(submissions).where(eq(submissions.id, id)))[0]!;
const count = async (table: "projects" | "submissions" | "comments" | "likes" | "stored_images", col: string, id: string) =>
  Number((await db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.raw(table)} where ${sql.raw(col)} = ${id}`))[0]!.n);

beforeAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});
afterAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});

describe("deleting an account erases the person's content", () => {
  it("removes their work, comments, likes and files, and fixes other people's counters", async () => {
    const leaver = await account();
    const mod = await account("moderator");
    const fan = await account();
    const bystander = await account();

    // The leaver's published work, with attention from others.
    const mine = await work(leaver.id, "Leaving soon");
    await decide(mod.id, mine.id, "approve", null);
    const fanComment = (await postComment(fan.id, mine.id, "nice one")).comment;
    await likeSubmission(fan.id, mine.id);
    const reportOnMine = await reportSubmission(fan.id, mine.id, { category: "spam", note: "" });
    const reportOnComment = await reportComment(leaver.id, fanComment.id, { category: "other", note: "" });
    await dismissReport(mod.id, reportOnMine.id, "fine");
    // And a pending one nobody has seen.
    const pendingOne = await work(leaver.id, "Never published");

    // The leaver's activity on someone else's published work.
    const theirs = await work(bystander.id, "Stays put");
    await decide(mod.id, theirs.id, "approve", null);
    await postComment(bystander.id, theirs.id, "my own comment stays");
    await postComment(leaver.id, theirs.id, "from the leaver");
    await likeSubmission(leaver.id, theirs.id);
    const leaverReport = await reportSubmission(leaver.id, theirs.id, { category: "spam", note: "" });
    expect((await subRow(theirs.id)).likeCount).toBe(1);
    expect((await subRow(theirs.id)).commentCount).toBe(2);

    // The files exist now.
    const ownedBefore = await db.select().from(storedImages).where(eq(storedImages.ownerId, leaver.id));
    expect(ownedBefore.length).toBeGreaterThan(0);
    for (const i of ownedBefore) expect(await getStorage().get(i.storageKey)).not.toBeNull();

    await deleteAccount(leaver.id, PW);

    // Gone from the public gallery, and from every table.
    expect(await getGalleryItem(mine.id)).toBeNull();
    expect((await listGallery({})).items.map((i) => i.id)).toEqual([theirs.id]);
    expect(await count("submissions", "author_id", leaver.id)).toBe(0);
    expect(await count("projects", "owner_id", leaver.id)).toBe(0);
    expect(await count("comments", "author_id", leaver.id)).toBe(0);
    expect(await count("likes", "user_id", leaver.id)).toBe(0);
    expect(await count("stored_images", "owner_id", leaver.id)).toBe(0);
    expect(await db.select().from(submissions).where(inArray(submissions.id, [mine.id, pendingOne.id]))).toHaveLength(0);
    for (const i of ownedBefore) expect(await getStorage().get(i.storageKey)).toBeNull();

    // Others' comments, likes and reports attached to the erased work went with it.
    expect(await count("comments", "submission_id", mine.id)).toBe(0);
    expect(await count("likes", "submission_id", mine.id)).toBe(0);
    const left = await db.select().from(reports).where(or(eq(reports.id, reportOnMine.id), eq(reports.id, reportOnComment.id)));
    expect(left).toHaveLength(0);

    // Other people's work is untouched, minus the leaver's likes and comments.
    const after = await subRow(theirs.id);
    expect(after.status).toBe("approved");
    expect(after.likeCount).toBe(0);
    expect(after.commentCount).toBe(1);
    expect(await count("comments", "author_id", bystander.id)).toBe(1);
    expect(await count("projects", "owner_id", bystander.id)).toBe(1);
    expect(await count("stored_images", "owner_id", bystander.id)).toBeGreaterThan(0);

    // The leaver's report about someone else's work is a record about that work: it stays.
    expect((await db.select().from(reports).where(eq(reports.id, leaverReport.id)))).toHaveLength(1);

    // The moderation log is kept, but the entry that pointed at an erased report loses the link.
    const approvals = await db.select().from(moderationActions).where(eq(moderationActions.targetId, mine.id));
    expect(approvals.map((a) => a.action)).toContain("approve");
    const dismissal = await db.select().from(moderationActions).where(eq(moderationActions.targetId, reportOnMine.id));
    expect(dismissal).toHaveLength(1);
    expect(dismissal[0]!.reportId).toBeNull();

    // The account itself is anonymised, as before.
    const [row] = await db.select().from(users).where(eq(users.id, leaver.id));
    expect(row!.deletedAt).not.toBeNull();
    expect(row!.displayName).toMatch(/^deleted-/);
  });

  it("is repeatable: erasing again finds nothing and fails nothing", async () => {
    const u = await account();
    await work(u.id, "Once");
    await deleteAccount(u.id, PW);
    expect(await db.transaction((tx) => eraseUserContent(tx, u.id))).toEqual([]);
  });

  it("a deleted account's late-arriving content is swept up by the maintenance job", async () => {
    const u = await account();
    await deleteAccount(u.id, PW);
    // As if a request that was already running finished after the deletion.
    const stray = await work(u.id, "Arrived late");
    const [img] = await db.select().from(storedImages).where(eq(storedImages.ownerId, u.id));
    expect(img).toBeDefined();

    const result = await runMaintenance();
    expect(result.erasedLeftovers).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(submissions).where(eq(submissions.id, stray.id))).toHaveLength(0);
    expect(await count("stored_images", "owner_id", u.id)).toBe(0);
    expect(await db.select().from(projects).where(eq(projects.ownerId, u.id))).toHaveLength(0);
    expect(await db.select().from(likes).where(eq(likes.userId, u.id))).toHaveLength(0);
    expect(await db.select().from(comments).where(eq(comments.authorId, u.id))).toHaveLength(0);
  });

  it("does not touch accounts that are not deleted", async () => {
    const keeper = await account();
    await work(keeper.id, "Keep me");
    await runMaintenance();
    expect(await count("submissions", "author_id", keeper.id)).toBe(1);
  });
});
