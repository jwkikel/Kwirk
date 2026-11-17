import { eq, inArray, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { projects, storedImages, submissionTags, submissions, tags, users } from "@/db/schema";
import { emptyDocument } from "@/editor/document";
import { getImageForActor, releaseImages, saveImage } from "@/modules/images/service";
import { getStorage } from "@/modules/images/storage";
import { createProject } from "@/modules/projects/service";
import {
  MAX_PENDING_PER_USER,
  createSubmission,
  getMySubmission,
  listMySubmissions,
  withdrawSubmission,
} from "./submissions";
import { getAuthorProfile, getGalleryItem, listGallery, listTags } from "./public";
import { encodeCursor } from "./validation";

const png = (w = 200, h = 120, r = 200) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r, g: 40, b: 40 } } }).png().toBuffer();

const reject = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { status?: number; code?: string });
const fileExists = async (key: string) => (await getStorage().get(key)) !== null;

let n = 0;
async function makeUser(role: "user" | "moderator" | "admin" = "user") {
  n += 1;
  const [u] = await db
    .insert(users)
    .values({ email: `g${n}@example.com`, displayName: `gallery_user_${n}`, passwordHash: "x", role })
    .returning({ id: users.id, displayName: users.displayName });
  return u!;
}

async function makeProject(userId: string, w = 200, h = 120) {
  const image = await saveImage(userId, await png(w, h));
  return createProject(userId, { sourceImageId: image.id, document: emptyDocument(w, h) });
}

const fields = (over: Partial<{ title: string; description: string; tags: string[] }> = {}) => ({
  title: "A fine piece",
  description: "",
  tags: [] as string[],
  ...over,
});

/** Approve a submission the way moderation will: status plus a publication time. */
const approve = (id: string, publishedAt: Date = new Date(), likeCount = 0) =>
  db.update(submissions).set({ status: "approved", publishedAt, likeCount }).where(eq(submissions.id, id));

const setStatus = (id: string, status: "pending" | "approved" | "rejected" | "withdrawn" | "unpublished") =>
  db.update(submissions).set({ status }).where(eq(submissions.id, id));

/** A submitted-and-approved piece, created through the real service. */
async function published(authorId: string, over: Parameters<typeof fields>[0] = {}, at?: Date, likes = 0) {
  const project = await makeProject(authorId);
  const sub = await createSubmission(authorId, project.id, fields(over), await png(200, 120, 90));
  await approve(sub.id, at, likes);
  return sub;
}

beforeAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});
afterAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});

describe("creating a submission", () => {
  it("starts pending, with normalised tags, and stores a snapshot and a small thumbnail", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id, 800, 600);
    const sub = await createSubmission(
      author.id,
      project.id,
      fields({ title: "Sunset", description: "Golden hour", tags: ["sky", "golden-hour"] }),
      await png(800, 600),
    );

    expect(sub).toMatchObject({ title: "Sunset", description: "Golden hour", status: "pending", statusReason: null });
    expect(sub.tags).toEqual(["golden-hour", "sky"]);
    expect(sub.project).toEqual({ id: project.id, name: "Untitled" });
    expect(sub.publishedAt).toBeNull();

    const [row] = await db.select().from(submissions).where(eq(submissions.id, sub.id));
    const [snap] = await db.select().from(storedImages).where(eq(storedImages.id, row!.snapshotImageId));
    const [thumb] = await db.select().from(storedImages).where(eq(storedImages.id, row!.thumbnailImageId!));
    expect([snap!.width, snap!.height]).toEqual([800, 600]);
    expect(thumb!.mimeType).toBe("image/webp");
    expect(Math.max(thumb!.width, thumb!.height)).toBe(480);
    expect(snap!.ownerId).toBe(author.id);
    expect(thumb!.ownerId).toBe(author.id);
    expect(await fileExists(snap!.storageKey)).toBe(true);
    expect(await fileExists(thumb!.storageKey)).toBe(true);
  });

  it("reuses an existing tag rather than creating a duplicate", async () => {
    const author = await makeUser();
    await published(author.id, { tags: ["shared-tag"] });
    await published(author.id, { tags: ["shared-tag"] });
    expect(await db.select().from(tags).where(eq(tags.name, "shared-tag"))).toHaveLength(1);
  });

  it("will not create a submission from someone else's project, or process its image", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const project = await makeProject(owner.id);
    const before = await db.select().from(storedImages).where(eq(storedImages.ownerId, stranger.id));
    const err = await reject(createSubmission(stranger.id, project.id, fields(), await png()));
    expect(err).toMatchObject({ status: 404 });
    const after = await db.select().from(storedImages).where(eq(storedImages.ownerId, stranger.id));
    expect(after.length).toBe(before.length); // refused before any image work
  });

  it("rejects a snapshot that is not an image, and leaves nothing behind", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id);
    const before = (await db.select().from(storedImages).where(eq(storedImages.ownerId, author.id))).length;
    const err = await reject(createSubmission(author.id, project.id, fields(), Buffer.from("not an image")));
    expect(err).toMatchObject({ status: 422, code: "invalid_image" });
    expect((await db.select().from(storedImages).where(eq(storedImages.ownerId, author.id))).length).toBe(before);
    expect(await db.select().from(submissions).where(eq(submissions.authorId, author.id))).toHaveLength(0);
  });

  it("allows only one pending submission per project", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id);
    await createSubmission(author.id, project.id, fields(), await png());
    const err = await reject(createSubmission(author.id, project.id, fields({ title: "Again" }), await png()));
    expect(err).toMatchObject({ status: 409, code: "already_pending" });
  });

  it("lets exactly one of two simultaneous submissions win, and cleans up the loser's images", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id);
    const before = (await db.select().from(storedImages).where(eq(storedImages.ownerId, author.id))).length;
    const bytes = await png();

    const results = await Promise.allSettled([
      createSubmission(author.id, project.id, fields({ title: "A" }), bytes),
      createSubmission(author.id, project.id, fields({ title: "B" }), bytes),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ status: 409, code: "already_pending" });
    expect(await db.select().from(submissions).where(eq(submissions.projectId, project.id))).toHaveLength(1);

    // Only the winner's two images were added; the loser's rows and files were removed.
    const after = await db.select().from(storedImages).where(eq(storedImages.ownerId, author.id));
    expect(after.length).toBe(before + 2);
    for (const img of after) expect(await fileExists(img.storageKey)).toBe(true);
  });

  it("allows a new submission once the previous one is no longer pending", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id);
    const first = await createSubmission(author.id, project.id, fields({ title: "One" }), await png());
    await setStatus(first.id, "rejected");
    const second = await createSubmission(author.id, project.id, fields({ title: "Two" }), await png());
    expect(second.status).toBe("pending");
    expect((await listMySubmissions(author.id)).total).toBe(2);
  });

  it("caps how many submissions can be waiting at once", async () => {
    const author = await makeUser();
    for (let i = 0; i < MAX_PENDING_PER_USER; i++) {
      const p = await makeProject(author.id, 40, 30);
      await createSubmission(author.id, p.id, fields({ title: `piece ${i}` }), await png(40, 30));
    }
    const extra = await makeProject(author.id, 40, 30);
    const err = await reject(createSubmission(author.id, extra.id, fields(), await png(40, 30)));
    expect(err).toMatchObject({ status: 409, code: "too_many_pending" });
  });
});

describe("the database enforces its own rules", () => {
  it("rejects over-long titles and descriptions and invalid tag names", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id);
    const sub = await createSubmission(author.id, project.id, fields(), await png());

    // drizzle wraps the driver error; the Postgres code (23514 = check violation) is on `cause`.
    const code = (e: unknown) => ((e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code);
    const update = (patch: Record<string, unknown>) =>
      db.update(submissions).set(patch).where(eq(submissions.id, sub.id)).then(() => undefined, code);
    expect(await update({ title: "x".repeat(81) })).toBe("23514");
    expect(await update({ title: "" })).toBe("23514");
    expect(await update({ description: "x".repeat(501) })).toBe("23514");
    expect(await update({ title: "x".repeat(80), description: "x".repeat(500) })).toBeUndefined(); // limits are inclusive

    const insertTag = (name: string) => db.insert(tags).values({ name }).then(() => undefined, code);
    expect(await insertTag("Upper")).toBe("23514");
    expect(await insertTag("-bad")).toBe("23514");
    expect(await insertTag("a")).toBe("23514");
    expect(await insertTag("x".repeat(25))).toBe("23514");
    expect(await insertTag("fine-tag")).toBeUndefined();
    expect(await insertTag("x".repeat(24))).toBeUndefined();
  });
});

describe("the author's own view", () => {
  it("lists only the author's submissions, newest first, filtered by status", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const pa = await makeProject(a.id);
    const first = await createSubmission(a.id, pa.id, fields({ title: "first" }), await png());
    await setStatus(first.id, "rejected");
    await db.update(submissions).set({ statusReason: "Not suitable" }).where(eq(submissions.id, first.id));
    const second = await createSubmission(a.id, pa.id, fields({ title: "second" }), await png());
    const pb = await makeProject(b.id);
    await createSubmission(b.id, pb.id, fields({ title: "someone else's" }), await png());

    const all = await listMySubmissions(a.id);
    expect(all.items.map((s) => s.title)).toEqual(["second", "first"]);
    expect(all.total).toBe(2);
    expect(all.items[1]).toMatchObject({ status: "rejected", statusReason: "Not suitable" });

    expect((await listMySubmissions(a.id, { status: "pending" })).items.map((s) => s.id)).toEqual([second.id]);
    expect((await listMySubmissions(a.id, { limit: 1, offset: 1 })).items.map((s) => s.title)).toEqual(["first"]);
  });

  it("shows pending work to its author but treats other people's as not found", async () => {
    const author = await makeUser();
    const stranger = await makeUser();
    const project = await makeProject(author.id);
    const sub = await createSubmission(author.id, project.id, fields(), await png());

    expect((await getMySubmission(author.id, sub.id)).status).toBe("pending");
    expect(await reject(getMySubmission(stranger.id, sub.id))).toMatchObject({ status: 404 });
    expect(await reject(getMySubmission(author.id, "00000000-0000-4000-8000-00000000dead"))).toMatchObject({ status: 404 });
  });

  it("keeps a submission, with no project link, after its project is deleted", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id);
    const sub = await createSubmission(author.id, project.id, fields(), await png());
    await setStatus(sub.id, "rejected");
    await db.delete(projects).where(eq(projects.id, project.id));
    expect((await getMySubmission(author.id, sub.id)).project).toBeNull();
  });
});

describe("withdrawing", () => {
  it("moves a pending submission to withdrawn, and frees the project for a new one", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id);
    const sub = await createSubmission(author.id, project.id, fields(), await png());

    expect((await withdrawSubmission(author.id, sub.id)).status).toBe("withdrawn");
    await expect(createSubmission(author.id, project.id, fields({ title: "retry" }), await png())).resolves.toBeDefined();
  });

  it("refuses anything that is no longer pending", async () => {
    const author = await makeUser();
    for (const status of ["approved", "rejected", "withdrawn", "unpublished"] as const) {
      const project = await makeProject(author.id, 40, 30);
      const sub = await createSubmission(author.id, project.id, fields(), await png(40, 30));
      await setStatus(sub.id, status);
      expect(await reject(withdrawSubmission(author.id, sub.id)), status).toMatchObject({ status: 409, code: "invalid_transition" });
      expect((await getMySubmission(author.id, sub.id)).status).toBe(status); // unchanged
    }
  });

  it("is author-only", async () => {
    const author = await makeUser();
    const stranger = await makeUser();
    const project = await makeProject(author.id);
    const sub = await createSubmission(author.id, project.id, fields(), await png());
    expect(await reject(withdrawSubmission(stranger.id, sub.id))).toMatchObject({ status: 404 });
    expect((await getMySubmission(author.id, sub.id)).status).toBe("pending");
  });
});

describe("what the public can see", () => {
  it("shows approved submissions and nothing else, in every listing", async () => {
    const author = await makeUser();
    const visible = await published(author.id, { title: "visible", tags: ["only-public"] });

    // One piece in every other state, all tagged the same way.
    const hidden: string[] = [];
    for (const status of ["pending", "rejected", "withdrawn", "unpublished"] as const) {
      const p = await makeProject(author.id, 40, 30);
      const s = await createSubmission(author.id, p.id, fields({ title: `hidden ${status}`, tags: ["only-public"] }), await png(40, 30));
      await setStatus(s.id, status);
      if (status === "unpublished") await db.update(submissions).set({ publishedAt: new Date() }).where(eq(submissions.id, s.id));
      hidden.push(s.id);
    }

    const everything = await listGallery({ limit: 60 });
    expect(everything.items.map((i) => i.id)).toContain(visible.id);
    for (const id of hidden) expect(everything.items.map((i) => i.id)).not.toContain(id);

    expect((await listGallery({ tag: "only-public" })).items.map((i) => i.id)).toEqual([visible.id]);
    expect((await listGallery({ authorId: author.id })).items.map((i) => i.id)).toEqual([visible.id]);
    for (const id of hidden) expect(await getGalleryItem(id)).toBeNull();
    expect(await getGalleryItem(visible.id)).not.toBeNull();
    expect(await listTags("only")).toEqual([{ name: "only-public", count: 1 }]); // not 5
    expect((await getAuthorProfile(author.id))?.approvedCount).toBe(1);
  });

  it("treats an approved item with no publication time as not public", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id);
    const sub = await createSubmission(author.id, project.id, fields({ title: "no date" }), await png());
    await setStatus(sub.id, "approved"); // status alone is not enough
    expect(await getGalleryItem(sub.id)).toBeNull();
    expect((await listGallery({ authorId: author.id })).items).toHaveLength(0);
  });

  it("exposes only safe fields", async () => {
    const author = await makeUser();
    const sub = await published(author.id, { title: "safe" });
    const item = await getGalleryItem(sub.id);
    const json = JSON.stringify(item);
    expect(json).not.toMatch(/example\.com|passwordHash|storageKey|storage_key|ownerId|owner_id|email/i);
    expect(item).toMatchObject({
      title: "safe",
      author: { id: author.id, displayName: author.displayName },
      imageUrl: expect.stringMatching(/^\/api\/v1\/images\//),
      thumbnailUrl: expect.stringMatching(/^\/api\/v1\/images\//),
    });
    expect(item!.thumbnailUrl).not.toBe(item!.imageUrl);
  });

  it("keeps an author's approved items after the account is deleted, under the anonymised name", async () => {
    const author = await makeUser();
    const sub = await published(author.id, { title: "outlives its author" });
    await db
      .update(users)
      .set({ deletedAt: new Date(), displayName: `deleted-${author.id.slice(0, 8)}`, email: `deleted+${author.id}@invalid.invalid` })
      .where(eq(users.id, author.id));
    const item = await getGalleryItem(sub.id);
    expect(item?.author.displayName).toMatch(/^deleted-/);
    expect(await getAuthorProfile(author.id)).toBeNull(); // but the profile is gone
  });
});

describe("author profiles", () => {
  it("exist only for people with approved work", async () => {
    const withWork = await makeUser();
    const withoutWork = await makeUser();
    const pendingOnly = await makeUser();
    await published(withWork.id);
    const p = await makeProject(pendingOnly.id);
    await createSubmission(pendingOnly.id, p.id, fields(), await png());

    expect(await getAuthorProfile(withWork.id)).toMatchObject({ displayName: withWork.displayName, approvedCount: 1 });
    expect(await getAuthorProfile(withoutWork.id)).toBeNull();
    expect(await getAuthorProfile(pendingOnly.id)).toBeNull();
    expect(await getAuthorProfile("00000000-0000-4000-8000-00000000dead")).toBeNull();
  });
});

describe("tags", () => {
  it("lists tags from approved work only, most used first, by prefix", async () => {
    await db.execute(sql`TRUNCATE tags CASCADE`);
    const a = await makeUser();
    await published(a.id, { tags: ["alpine", "alps"] });
    await published(a.id, { tags: ["alpine"] });
    const p = await makeProject(a.id, 40, 30);
    await createSubmission(a.id, p.id, fields({ tags: ["alpha-secret"] }), await png(40, 30)); // pending

    expect(await listTags("al")).toEqual([
      { name: "alpine", count: 2 },
      { name: "alps", count: 1 },
    ]);
    expect(await listTags("alpha")).toEqual([]); // only in pending work
    expect((await listTags("")).map((t) => t.name)).toEqual(["alpine", "alps"]);
  });

  it("treats wildcard and injection characters as plain text, never as a pattern", async () => {
    await db.execute(sql`TRUNCATE tags CASCADE`);
    const a = await makeUser();
    await published(a.id, { tags: ["ab", "b1"] });

    // If "%" were a wildcard, "%b" would also match "ab". It must only match tags starting with b.
    expect((await listTags("%b")).map((t) => t.name)).toEqual(["b1"]);
    // "_" must not match "any single character" either: "a_" is the prefix "a", which only fits "ab".
    expect((await listTags("a_")).map((t) => t.name)).toEqual(["ab"]);
    // Injection attempts are reduced to harmless letters and match nothing.
    expect(await listTags("' OR 1=1 --")).toEqual([]);
    expect(await listTags("x'); DROP TABLE tags; --")).toEqual([]);
    expect(await db.select().from(tags)).toHaveLength(2); // the table is intact
  });
});

describe("pagination", () => {
  /** Insert approved rows directly; they share one image, which is all a listing needs. */
  async function seed(authorId: string, specs: { at: Date; likes?: number; title?: string; tags?: string[] }[]) {
    const image = await saveImage(authorId, await png(40, 30));
    const rows = await db
      .insert(submissions)
      .values(
        specs.map((s, i) => ({
          projectId: null,
          authorId,
          snapshotImageId: image.id,
          thumbnailImageId: image.id,
          title: s.title ?? `item ${i}`,
          status: "approved" as const,
          publishedAt: s.at,
          likeCount: s.likes ?? 0,
        })),
      )
      .returning({ id: submissions.id, publishedAt: submissions.publishedAt, likeCount: submissions.likeCount });
    return rows;
  }

  async function allPages(options: Parameters<typeof listGallery>[0]) {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 50; guard++) {
      const page = await listGallery({ ...options, cursor });
      seen.push(...page.items.map((i) => i.id));
      if (!page.nextCursor) return seen;
      cursor = page.nextCursor;
    }
    throw new Error("pagination did not terminate");
  }

  const T = (minutes: number) => new Date(Date.UTC(2030, 0, 1, 12, minutes, 0, 123));

  it("walks every item exactly once, newest first, including items that share a timestamp", async () => {
    await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
    const author = await makeUser();
    // Seven items; two pairs have identical publication times, so the id tie-break is exercised.
    const rows = await seed(author.id, [T(1), T(2), T(2), T(3), T(4), T(4), T(5)].map((at) => ({ at })));

    const expected = [...rows]
      .sort((a, b) => b.publishedAt!.getTime() - a.publishedAt!.getTime() || (a.id < b.id ? 1 : -1))
      .map((r) => r.id);

    const viaPages = await allPages({ limit: 3 });
    expect(viaPages).toEqual(expected);
    expect(new Set(viaPages).size).toBe(7);
    expect(await allPages({ limit: 1 })).toEqual(expected);
    expect(await allPages({ limit: 60 })).toEqual(expected);
  });

  it("reports no next page when the results fit exactly", async () => {
    const page = await listGallery({ limit: 7 });
    expect(page.items).toHaveLength(7);
    expect(page.nextCursor).toBeNull();
    expect((await listGallery({ limit: 6 })).nextCursor).not.toBeNull();
  });

  it("stays consistent when new items are published between pages", async () => {
    const author = (await db.select().from(users).limit(1))[0]!;
    const first = await listGallery({ limit: 3 });
    await seed(author.id, [{ at: T(30), title: "published mid-browse" }]); // newer than everything
    const second = await listGallery({ limit: 3, cursor: first.nextCursor! });

    const ids = [...first.items, ...second.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(6); // no repeats, nothing skipped
    expect(second.items.map((i) => i.title)).not.toContain("published mid-browse");
  });

  it("orders by likes, then recency, with a cursor that handles ties", async () => {
    await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
    const author = await makeUser();
    const rows = await seed(
      author.id,
      [
        { at: T(1), likes: 5 },
        { at: T(2), likes: 5 },
        { at: T(3), likes: 3 },
        { at: T(4), likes: 3 },
        { at: T(5), likes: 3 },
        { at: T(6), likes: 0 },
        { at: T(7), likes: 0 },
      ],
    );
    const expected = [...rows]
      .sort(
        (a, b) =>
          b.likeCount - a.likeCount ||
          b.publishedAt!.getTime() - a.publishedAt!.getTime() ||
          (a.id < b.id ? 1 : -1),
      )
      .map((r) => r.id);

    expect(await allPages({ sort: "likes", limit: 2 })).toEqual(expected);
    const top = await listGallery({ sort: "likes", limit: 2 });
    expect(top.items.map((i) => i.likeCount)).toEqual([5, 5]);
  });

  it("combines paging with tag and author filters", async () => {
    await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
    const a = await makeUser();
    const b = await makeUser();
    const rowsA = await seed(a.id, [T(1), T(2), T(3), T(4)].map((at) => ({ at })));
    await seed(b.id, [T(5), T(6)].map((at) => ({ at })));
    // Tag two of A's items.
    const [tag] = await db.insert(tags).values({ name: "filter-me" }).returning({ id: tags.id });
    await db.insert(submissionTags).values([rowsA[0]!, rowsA[2]!].map((r) => ({ submissionId: r.id, tagId: tag!.id })));

    expect(await allPages({ authorId: a.id, limit: 3 })).toHaveLength(4);
    expect(await allPages({ authorId: b.id, limit: 1 })).toHaveLength(2);
    expect((await allPages({ tag: "filter-me", limit: 1 })).sort()).toEqual([rowsA[0]!.id, rowsA[2]!.id].sort());
    expect(await allPages({ tag: "Filter Me", limit: 5 })).toHaveLength(2); // tag is normalised too
    expect(await allPages({ tag: "no-such-tag" })).toEqual([]);
  });

  it("rejects bad, tampered, and mismatched cursors with a 400", async () => {
    const page = await listGallery({ limit: 1 });
    expect(page.nextCursor).not.toBeNull();
    const bad = ["garbage", "", Buffer.from("{}").toString("base64url")];
    for (const cursor of bad.filter(Boolean)) {
      expect(await reject(listGallery({ cursor })), cursor).toMatchObject({ status: 400, code: "invalid_cursor" });
    }
    // A cursor made for one sort order is not valid for the other.
    expect(await reject(listGallery({ sort: "likes", cursor: page.nextCursor! }))).toMatchObject({ code: "invalid_cursor" });
    const likesCursor = encodeCursor({ likes: 1, ts: "2030-01-01T12:00:00.123000Z", id: "00000000-0000-4000-8000-000000000001" });
    expect(await reject(listGallery({ sort: "newest", cursor: likesCursor }))).toMatchObject({ code: "invalid_cursor" });
  });
});

describe("who may see submission images", () => {
  it("shows a pending thumbnail to its author and moderators only, and an approved one to everyone", async () => {
    await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
    const author = await makeUser();
    const stranger = await makeUser();
    const mod = await makeUser("moderator");
    const project = await makeProject(author.id);
    const sub = await createSubmission(author.id, project.id, fields(), await png());
    const [row] = await db.select().from(submissions).where(eq(submissions.id, sub.id));

    for (const id of [row!.snapshotImageId, row!.thumbnailImageId!]) {
      expect(await getImageForActor({ id: author.id, role: "user" }, id)).toMatchObject({ visibility: "private" });
      expect(await getImageForActor({ id: mod.id, role: "moderator" }, id)).toMatchObject({ visibility: "private" });
      expect(await getImageForActor({ id: stranger.id, role: "user" }, id)).toBeNull();
      expect(await getImageForActor({ id: null, role: "guest" }, id)).toBeNull();
    }

    await approve(sub.id);
    for (const id of [row!.snapshotImageId, row!.thumbnailImageId!]) {
      expect(await getImageForActor({ id: null, role: "guest" }, id)).toMatchObject({ visibility: "public" });
    }

    await setStatus(sub.id, "unpublished");
    for (const id of [row!.snapshotImageId, row!.thumbnailImageId!]) {
      expect(await getImageForActor({ id: null, role: "guest" }, id)).toBeNull();
    }
  });

  it("never deletes a thumbnail that a submission still uses", async () => {
    const author = await makeUser();
    const project = await makeProject(author.id);
    const sub = await createSubmission(author.id, project.id, fields(), await png());
    const [row] = await db.select().from(submissions).where(eq(submissions.id, sub.id));
    const keys = await db.transaction((tx) => releaseImages(tx, [row!.snapshotImageId, row!.thumbnailImageId]));
    expect(keys).toEqual([]);
    expect(await db.select().from(storedImages).where(inArray(storedImages.id, [row!.snapshotImageId, row!.thumbnailImageId!]))).toHaveLength(2);
  });
});
