import { and, eq, inArray, isNotNull, lt, notExists, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { assets, projects, storedImages, submissions } from "@/db/schema";
import { HttpError, hasRole } from "@/lib/authz";
import { logError } from "@/lib/log";
import { type ProcessOptions, processImage } from "./process";
import { getScanner } from "./scan";
import { getStorage, newStorageKey } from "./storage";

export type StoredImage = typeof storedImages.$inferSelect;
type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export const userQuotaBytes = (): number => Number(process.env.USER_IMAGE_QUOTA_BYTES ?? 200 * 1024 * 1024);

export const imageUrl = (id: string): string => `/api/v1/images/${id}`;

/** Validate, sanitise, store, and record an uploaded image owned by `ownerId`. */
export async function saveImage(
  ownerId: string,
  input: Buffer,
  options?: ProcessOptions,
): Promise<StoredImage> {
  const processed = await processImage(input, options);

  // Content scanning (a no-op until the operator installs a scanner). Fails closed: if the scanner
  // can't answer, the image is not stored, rather than being let through unchecked.
  let verdict;
  try {
    verdict = await getScanner().scan(processed.data, { ownerId });
  } catch (e) {
    logError("image_scanner_failed", e);
    throw new HttpError(503, "scan_unavailable", "We couldn't check that image right now. Please try again shortly.");
  }
  if (!verdict.ok) {
    throw new HttpError(422, "image_rejected", "That image can't be used. See the content guidelines.");
  }

  const [usage] = await db
    .select({ bytes: sql<number>`coalesce(sum(${storedImages.byteSize}), 0)::int` })
    .from(storedImages)
    .where(eq(storedImages.ownerId, ownerId));
  if ((usage?.bytes ?? 0) + processed.data.length > userQuotaBytes()) {
    throw new HttpError(413, "quota_exceeded", "You've reached your storage limit. Delete some projects to free space.");
  }

  const key = newStorageKey(processed.ext);
  await getStorage().put(key, processed.data);
  try {
    const [row] = await db
      .insert(storedImages)
      .values({
        ownerId,
        storageKey: key,
        mimeType: processed.mimeType,
        width: processed.width,
        height: processed.height,
        byteSize: processed.data.length,
        contentHash: processed.contentHash,
      })
      .returning();
    if (!row) throw new Error("Insert returned no row");
    return row;
  } catch (e) {
    await getStorage().delete(key).catch(() => undefined); // don't leave an unrecorded file behind
    throw e;
  }
}

/** True when nothing (project, submission, or asset) refers to the image. */
const unreferenced = (tx: DbOrTx) =>
  and(
    notExists(
      tx
        .select({ x: sql`1` })
        .from(projects)
        .where(or(eq(projects.sourceImageId, storedImages.id), eq(projects.thumbnailId, storedImages.id))),
    ),
    notExists(
      tx
        .select({ x: sql`1` })
        .from(submissions)
        .where(or(eq(submissions.snapshotImageId, storedImages.id), eq(submissions.thumbnailImageId, storedImages.id))),
    ),
    notExists(tx.select({ x: sql`1` }).from(assets).where(eq(assets.imageId, storedImages.id))),
  );

/**
 * Delete the given image rows if nothing refers to them anymore. Returns the storage keys whose
 * files should be removed. Call `deleteFiles` with them only after the transaction commits, so a
 * rollback never leaves a row pointing at a missing file.
 */
export async function releaseImages(tx: DbOrTx, ids: (string | null)[]): Promise<string[]> {
  const real = ids.filter((i): i is string => !!i);
  if (real.length === 0) return [];
  const gone = await tx
    .delete(storedImages)
    .where(and(inArray(storedImages.id, real), unreferenced(tx)))
    .returning({ key: storedImages.storageKey });
  return gone.map((g) => g.key);
}

export async function deleteFiles(keys: string[]): Promise<void> {
  const storage = getStorage();
  await Promise.all(keys.map((k) => storage.delete(k).catch((e) => console.error("Failed to delete image file", k, e))));
}

/**
 * Remove images that were uploaded but never attached to anything (for example an upload where
 * the user closed the tab before saving). Only touches user uploads older than `olderThanMs`.
 */
export async function pruneOrphanImages(olderThanMs = 24 * 60 * 60 * 1000): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanMs);
  const keys = await db
    .delete(storedImages)
    .where(and(isNotNull(storedImages.ownerId), lt(storedImages.createdAt, cutoff), unreferenced(db)))
    .returning({ key: storedImages.storageKey });
  await deleteFiles(keys.map((k) => k.key));
  return keys.length;
}

export interface ImageAccess {
  image: StoredImage;
  data: Buffer;
  /** "public" images may be cached by shared caches; "private" ones must not be. */
  visibility: "public" | "private";
}

/**
 * Authorisation for reading an image. Returns null (shown as 404) when the actor may not see it,
 * so existence is never revealed. Rules:
 *  - the uploader always can;
 *  - a moderator can view submission snapshots and thumbnails (to review them), but not other
 *    users' private source images or project previews;
 *  - anyone can view the snapshot and thumbnail of an approved submission.
 */
export async function getImageForActor(
  actor: { id: string | null; role: Parameters<typeof hasRole>[0] },
  imageId: string,
): Promise<ImageAccess | null> {
  const [image] = await db.select().from(storedImages).where(eq(storedImages.id, imageId)).limit(1);
  if (!image) return null;

  // A submission's thumbnail is exactly as visible as its snapshot.
  const snapshots = await db
    .select({ status: submissions.status, publishedAt: submissions.publishedAt })
    .from(submissions)
    .where(or(eq(submissions.snapshotImageId, imageId), eq(submissions.thumbnailImageId, imageId)));

  let visibility: ImageAccess["visibility"] | null = null;
  // Same rule as publiclyVisible(): approved and published.
  if (snapshots.some((s) => s.status === "approved" && s.publishedAt !== null)) visibility = "public";
  else if (actor.id && image.ownerId === actor.id) visibility = "private";
  else if (snapshots.length > 0 && hasRole(actor.role, "moderator")) visibility = "private";
  if (!visibility) return null;

  const data = await getStorage().get(image.storageKey);
  if (!data) return null;
  return { image, data, visibility };
}
