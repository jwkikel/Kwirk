import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { projects, storedImages, submissions, users } from "@/db/schema";
import { emptyDocument } from "@/editor/document";
import {
  getImageForActor,
  pruneOrphanImages,
  releaseImages,
  saveImage,
} from "@/modules/images/service";
import { getStorage } from "@/modules/images/storage";
import {
  MAX_PROJECTS_PER_USER,
  createProject,
  deleteProject,
  getProject,
  listProjects,
  renameProject,
  setThumbnail,
  updateProject,
} from "./service";

const png = (w = 120, h = 80, r = 200) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r, g: 30, b: 30 } } }).png().toBuffer();

const reject = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { status?: number; code?: string });

let n = 0;
async function makeUser(role: "user" | "moderator" | "admin" = "user") {
  n += 1;
  const [u] = await db
    .insert(users)
    .values({ email: `p${n}@example.com`, displayName: `proj_user_${n}`, passwordHash: "x", role })
    .returning({ id: users.id, role: users.role });
  return u!;
}

/** Upload an image and create a project around it, the way the editor does. */
async function makeProject(userId: string, w = 120, h = 80) {
  const image = await saveImage(userId, await png(w, h));
  const project = await createProject(userId, { sourceImageId: image.id, document: emptyDocument(w, h) });
  return { image, project };
}

async function makeSubmission(authorId: string, projectId: string | null, status: "pending" | "approved" | "unpublished") {
  const snapshot = await saveImage(authorId, await png(60, 40, 90));
  const [s] = await db
    .insert(submissions)
    // An approved submission always has a publication time (moderation sets both together).
    .values({ projectId, authorId, snapshotImageId: snapshot.id, title: "t", status, publishedAt: status === "approved" ? new Date() : null })
    .returning({ id: submissions.id });
  return { submission: s!, snapshot };
}

const fileExists = async (key: string) => (await getStorage().get(key)) !== null;

beforeAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images CASCADE`);
});
afterAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images CASCADE`);
});
beforeEach(() => {
  delete process.env.USER_IMAGE_QUOTA_BYTES;
});

describe("saving images", () => {
  it("stores sanitised bytes on disk and records them against the owner", async () => {
    const owner = await makeUser();
    const image = await saveImage(owner.id, await png(300, 200));

    expect(image.ownerId).toBe(owner.id);
    expect([image.width, image.height]).toEqual([300, 200]);
    expect(image.mimeType).toBe("image/png");
    const bytes = await getStorage().get(image.storageKey);
    expect(bytes?.length).toBe(image.byteSize);
    expect(image.storageKey).toMatch(/^[0-9a-f]{2}\/[0-9a-f-]{36}\.png$/);
  });

  it("rejects non-images without writing anything", async () => {
    const owner = await makeUser();
    const before = await db.select().from(storedImages).where(eq(storedImages.ownerId, owner.id));
    expect(await reject(saveImage(owner.id, Buffer.from("not an image")))).toMatchObject({ status: 422, code: "invalid_image" });
    const after = await db.select().from(storedImages).where(eq(storedImages.ownerId, owner.id));
    expect(after.length).toBe(before.length);
  });

  it("enforces the per-user storage quota", async () => {
    const owner = await makeUser();
    await saveImage(owner.id, await png(200, 200));
    process.env.USER_IMAGE_QUOTA_BYTES = "100"; // already over
    const err = await reject(saveImage(owner.id, await png(50, 50)));
    expect(err).toMatchObject({ status: 413, code: "quota_exceeded" });
    const other = await makeUser();
    process.env.USER_IMAGE_QUOTA_BYTES = "100000";
    await expect(saveImage(other.id, await png(50, 50))).resolves.toBeDefined(); // quotas are per user
  });
});

describe("who may read an image", () => {
  it("lets the uploader see their own images, and nobody else", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const { image } = await makeProject(owner.id);

    expect(await getImageForActor({ id: owner.id, role: "user" }, image.id)).toMatchObject({ visibility: "private" });
    expect(await getImageForActor({ id: stranger.id, role: "user" }, image.id)).toBeNull();
    expect(await getImageForActor({ id: null, role: "guest" }, image.id)).toBeNull();
  });

  it("does not let moderators browse other users' private source images", async () => {
    const owner = await makeUser();
    const mod = await makeUser("moderator");
    const { image } = await makeProject(owner.id);
    expect(await getImageForActor({ id: mod.id, role: "moderator" }, image.id)).toBeNull();
    expect(await getImageForActor({ id: mod.id, role: "admin" }, image.id)).toBeNull();
  });

  it("lets moderators review a pending submission's snapshot, but not the public", async () => {
    const owner = await makeUser();
    const mod = await makeUser("moderator");
    const { project } = await makeProject(owner.id);
    const { snapshot } = await makeSubmission(owner.id, project.id, "pending");

    expect(await getImageForActor({ id: mod.id, role: "moderator" }, snapshot.id)).toMatchObject({ visibility: "private" });
    expect(await getImageForActor({ id: null, role: "guest" }, snapshot.id)).toBeNull();
  });

  it("makes an approved snapshot public, and private again once unpublished", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    const { submission, snapshot } = await makeSubmission(owner.id, project.id, "approved");

    expect(await getImageForActor({ id: null, role: "guest" }, snapshot.id)).toMatchObject({ visibility: "public" });

    await db.update(submissions).set({ status: "unpublished" }).where(eq(submissions.id, submission.id));
    expect(await getImageForActor({ id: null, role: "guest" }, snapshot.id)).toBeNull();
    expect(await getImageForActor({ id: owner.id, role: "user" }, snapshot.id)).not.toBeNull();
  });

  it("returns null for unknown ids and for rows whose file is missing", async () => {
    const owner = await makeUser();
    expect(await getImageForActor({ id: owner.id, role: "user" }, "00000000-0000-4000-8000-00000000dead")).toBeNull();
    const { image } = await makeProject(owner.id);
    await getStorage().delete(image.storageKey);
    expect(await getImageForActor({ id: owner.id, role: "user" }, image.id)).toBeNull();
  });
});

describe("creating projects", () => {
  it("creates a project sized from its image, at version 1", async () => {
    const owner = await makeUser();
    const { image, project } = await makeProject(owner.id, 300, 200);
    expect(project).toMatchObject({ name: "Untitled", version: 1, canvas: { width: 300, height: 200 }, thumbnailUrl: null });
    expect(project.sourceImageUrl).toBe(`/api/v1/images/${image.id}`);
    expect(project.document.canvas).toEqual({ width: 300, height: 200 });
  });

  it("refuses an image the user does not own", async () => {
    const owner = await makeUser();
    const thief = await makeUser();
    const image = await saveImage(owner.id, await png());
    const err = await reject(createProject(thief.id, { sourceImageId: image.id, document: emptyDocument(120, 80) }));
    expect(err).toMatchObject({ status: 422, code: "validation_error" });
    expect(await reject(createProject(thief.id, { sourceImageId: "00000000-0000-4000-8000-00000000dead", document: emptyDocument(1, 1) }))).toMatchObject({ status: 422 });
  });

  it("refuses a document whose canvas does not match the image", async () => {
    const owner = await makeUser();
    const image = await saveImage(owner.id, await png(120, 80));
    const err = await reject(createProject(owner.id, { sourceImageId: image.id, document: emptyDocument(999, 80) }));
    expect(err).toMatchObject({ status: 422, code: "canvas_mismatch" });
  });

  it("enforces the per-user project limit", async () => {
    const owner = await makeUser();
    const image = await saveImage(owner.id, await png());
    await db.insert(projects).values(
      Array.from({ length: MAX_PROJECTS_PER_USER }, (_, i) => ({
        ownerId: owner.id,
        name: `p${i}`,
        sourceImageId: image.id,
        document: emptyDocument(120, 80),
      })),
    );
    const err = await reject(createProject(owner.id, { sourceImageId: image.id, document: emptyDocument(120, 80) }));
    expect(err).toMatchObject({ status: 409, code: "project_limit" });
  });
});

describe("reading projects", () => {
  it("lists only the caller's projects, most recently updated first", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const first = (await makeProject(a.id)).project;
    const second = (await makeProject(a.id)).project;
    await makeProject(b.id);

    await updateProject(a.id, first.id, 1, { document: emptyDocument(120, 80) });
    const list = await listProjects(a.id);
    expect(list.map((p) => p.id)).toEqual([first.id, second.id]);
    expect(list.every((p) => !("document" in p))).toBe(true); // summaries stay small
  });

  it("treats another user's project exactly like a missing one", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const { project } = await makeProject(owner.id);
    expect(await reject(getProject(stranger.id, project.id))).toMatchObject({ status: 404 });
    expect(await reject(getProject(stranger.id, "00000000-0000-4000-8000-00000000dead"))).toMatchObject({ status: 404 });
  });
});

describe("saving projects", () => {
  const withLayer = (id: string) => ({
    ...emptyDocument(120, 80),
    layers: [
      {
        type: "text" as const,
        id,
        text: "hi",
        fontSize: 40,
        color: "#fff",
        transform: { x: 1, y: 2, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1 },
      },
    ],
  });

  it("stores the document and bumps the version", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    const saved = await updateProject(owner.id, project.id, 1, { name: "Renamed", document: withLayer("l1") });
    expect(saved.version).toBe(2);
    expect(saved.name).toBe("Renamed");
    expect(saved.document.layers).toHaveLength(1);
    expect((await getProject(owner.id, project.id)).document.layers[0]?.id).toBe("l1");
  });

  it("keeps the name when none is sent", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    await renameProject(owner.id, project.id, "Keep me");
    const saved = await updateProject(owner.id, project.id, 1, { document: withLayer("l1") });
    expect(saved.name).toBe("Keep me");
  });

  it("rejects a stale version without overwriting anything", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    await updateProject(owner.id, project.id, 1, { document: withLayer("from-tab-1") });

    const err = await reject(updateProject(owner.id, project.id, 1, { document: withLayer("from-tab-2") }));
    expect(err).toMatchObject({ status: 412, code: "version_conflict" });
    const now = await getProject(owner.id, project.id);
    expect(now.version).toBe(2);
    expect(now.document.layers[0]?.id).toBe("from-tab-1");
  });

  it("lets exactly one of two simultaneous saves win", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    const results = await Promise.allSettled([
      updateProject(owner.id, project.id, 1, { document: withLayer("racer-a") }),
      updateProject(owner.id, project.id, 1, { document: withLayer("racer-b") }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ status: 412 });
    expect((await getProject(owner.id, project.id)).version).toBe(2);
  });

  it("will not let another user save to someone's project", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const { project } = await makeProject(owner.id);
    expect(await reject(updateProject(stranger.id, project.id, 1, { document: withLayer("x") }))).toMatchObject({ status: 404 });
    expect((await getProject(owner.id, project.id)).version).toBe(1);
  });

  it("refuses a document that no longer matches the image", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    const err = await reject(updateProject(owner.id, project.id, 1, { document: emptyDocument(500, 500) }));
    expect(err).toMatchObject({ status: 422, code: "canvas_mismatch" });
  });

  it("renames without moving the version, and only for the owner", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const { project } = await makeProject(owner.id);
    const renamed = await renameProject(owner.id, project.id, "New name");
    expect(renamed).toMatchObject({ name: "New name", version: 1 });
    expect(await reject(renameProject(stranger.id, project.id, "Hijacked"))).toMatchObject({ status: 404 });
  });
});

describe("thumbnails", () => {
  it("attaches a small WebP preview without touching the version", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    const updated = await setThumbnail(owner.id, project.id, await png(1000, 600));
    expect(updated.version).toBe(1);
    expect(updated.thumbnailUrl).toMatch(/^\/api\/v1\/images\//);

    const [row] = await db.select().from(projects).where(eq(projects.id, project.id));
    const [thumb] = await db.select().from(storedImages).where(eq(storedImages.id, row!.thumbnailId!));
    expect(thumb?.mimeType).toBe("image/webp");
    expect(Math.max(thumb!.width, thumb!.height)).toBeLessThanOrEqual(512);
  });

  it("replaces the previous thumbnail and deletes its row and file", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    await setThumbnail(owner.id, project.id, await png(300, 200, 10));
    const [first] = await db.select().from(projects).where(eq(projects.id, project.id));
    const [oldImage] = await db.select().from(storedImages).where(eq(storedImages.id, first!.thumbnailId!));

    await setThumbnail(owner.id, project.id, await png(300, 200, 250));
    expect(await db.select().from(storedImages).where(eq(storedImages.id, oldImage!.id))).toHaveLength(0);
    expect(await fileExists(oldImage!.storageKey)).toBe(false);
  });

  it("is owner-only", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const { project } = await makeProject(owner.id);
    expect(await reject(setThumbnail(stranger.id, project.id, await png()))).toMatchObject({ status: 404 });
  });
});

describe("deleting projects", () => {
  it("removes the project and the images only it used, rows and files", async () => {
    const owner = await makeUser();
    const { image, project } = await makeProject(owner.id);
    await setThumbnail(owner.id, project.id, await png(200, 100));
    const [row] = await db.select().from(projects).where(eq(projects.id, project.id));
    const [thumb] = await db.select().from(storedImages).where(eq(storedImages.id, row!.thumbnailId!));

    await deleteProject(owner.id, project.id);

    expect(await db.select().from(projects).where(eq(projects.id, project.id))).toHaveLength(0);
    expect(await db.select().from(storedImages).where(eq(storedImages.id, image.id))).toHaveLength(0);
    expect(await fileExists(image.storageKey)).toBe(false);
    expect(await fileExists(thumb!.storageKey)).toBe(false);
  });

  it("is owner-only and reports a missing project as 404", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const { project } = await makeProject(owner.id);
    expect(await reject(deleteProject(stranger.id, project.id))).toMatchObject({ status: 404 });
    expect(await getProject(owner.id, project.id)).toBeDefined();
    await deleteProject(owner.id, project.id);
    expect(await reject(deleteProject(owner.id, project.id))).toMatchObject({ status: 404 });
  });

  it("is blocked while a submission is pending review", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    await makeSubmission(owner.id, project.id, "pending");
    expect(await reject(deleteProject(owner.id, project.id))).toMatchObject({ status: 409, code: "has_pending_submissions" });
    expect(await getProject(owner.id, project.id)).toBeDefined();
  });

  it("leaves a published submission and its snapshot intact", async () => {
    const owner = await makeUser();
    const { project } = await makeProject(owner.id);
    const { submission, snapshot } = await makeSubmission(owner.id, project.id, "approved");

    await deleteProject(owner.id, project.id);

    const [kept] = await db.select().from(submissions).where(eq(submissions.id, submission.id));
    expect(kept).toMatchObject({ status: "approved", projectId: null });
    expect(await fileExists(snapshot.storageKey)).toBe(true);
    expect(await getImageForActor({ id: null, role: "guest" }, snapshot.id)).not.toBeNull();
  });

  it("keeps an image that something else still uses", async () => {
    const owner = await makeUser();
    const { image, project } = await makeProject(owner.id);
    const [second] = await db
      .insert(projects)
      .values({ ownerId: owner.id, name: "shares image", sourceImageId: image.id, document: emptyDocument(120, 80) })
      .returning({ id: projects.id });

    await deleteProject(owner.id, project.id);
    expect(await db.select().from(storedImages).where(eq(storedImages.id, image.id))).toHaveLength(1);
    expect(await fileExists(image.storageKey)).toBe(true);

    await deleteProject(owner.id, second!.id);
    expect(await db.select().from(storedImages).where(eq(storedImages.id, image.id))).toHaveLength(0);
  });
});

describe("orphaned uploads", () => {
  it("removes old unattached uploads, and nothing that is in use or recent", async () => {
    const owner = await makeUser();
    const attached = (await makeProject(owner.id)).image;
    const oldOrphan = await saveImage(owner.id, await png(30, 30, 1));
    const freshOrphan = await saveImage(owner.id, await png(30, 30, 2));
    await db.update(storedImages).set({ createdAt: new Date(Date.now() - 48 * 3600_000) }).where(eq(storedImages.id, oldOrphan.id));
    await db.update(storedImages).set({ createdAt: new Date(Date.now() - 48 * 3600_000) }).where(eq(storedImages.id, attached.id));

    const removed = await pruneOrphanImages(24 * 3600_000);

    expect(removed).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(storedImages).where(eq(storedImages.id, oldOrphan.id))).toHaveLength(0);
    expect(await fileExists(oldOrphan.storageKey)).toBe(false);
    expect(await db.select().from(storedImages).where(eq(storedImages.id, freshOrphan.id))).toHaveLength(1);
    expect(await db.select().from(storedImages).where(eq(storedImages.id, attached.id))).toHaveLength(1);
    expect(await fileExists(attached.storageKey)).toBe(true);
  });

  it("releaseImages refuses to delete referenced images", async () => {
    const owner = await makeUser();
    const { image } = await makeProject(owner.id);
    const keys = await db.transaction((tx) => releaseImages(tx, [image.id, null]));
    expect(keys).toEqual([]);
    expect(await db.select().from(storedImages).where(eq(storedImages.id, image.id))).toHaveLength(1);
  });
});
