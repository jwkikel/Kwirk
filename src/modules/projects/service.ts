import { and, count, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { projects, storedImages, submissions } from "@/db/schema";
import { HttpError } from "@/lib/authz";
import { ApiError } from "@/lib/errors";
import type { ProjectDocument } from "@/editor/document";
import { deleteFiles, imageUrl, releaseImages, saveImage } from "@/modules/images/service";

export const MAX_PROJECTS_PER_USER = 200;

export interface ProjectSummary {
  id: string;
  name: string;
  version: number;
  canvas: { width: number; height: number };
  thumbnailUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectDetail extends ProjectSummary {
  sourceImageId: string;
  sourceImageUrl: string;
  document: ProjectDocument;
}

const SELECT = {
  id: projects.id,
  name: projects.name,
  version: projects.version,
  thumbnailId: projects.thumbnailId,
  sourceImageId: projects.sourceImageId,
  document: projects.document,
  createdAt: projects.createdAt,
  updatedAt: projects.updatedAt,
  width: storedImages.width,
  height: storedImages.height,
};
type Row = {
  id: string;
  name: string;
  version: number;
  thumbnailId: string | null;
  sourceImageId: string;
  document: unknown;
  createdAt: Date;
  updatedAt: Date;
  width: number;
  height: number;
};

const toSummary = (r: Row): ProjectSummary => ({
  id: r.id,
  name: r.name,
  version: r.version,
  canvas: { width: r.width, height: r.height },
  thumbnailUrl: r.thumbnailId ? imageUrl(r.thumbnailId) : null,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const toDetail = (r: Row): ProjectDetail => ({
  ...toSummary(r),
  sourceImageId: r.sourceImageId,
  sourceImageUrl: imageUrl(r.sourceImageId),
  document: r.document as ProjectDocument,
});

const notFound = () => new HttpError(404, "not_found", "Project not found.");

/** Owner-scoped load. Another user's project is indistinguishable from a missing one. */
async function loadOwned(userId: string, id: string): Promise<Row> {
  const [row] = await db
    .select(SELECT)
    .from(projects)
    .innerJoin(storedImages, eq(storedImages.id, projects.sourceImageId))
    .where(and(eq(projects.id, id), eq(projects.ownerId, userId)))
    .limit(1);
  if (!row) throw notFound();
  return row;
}

/** The document's canvas must match the source image, or the editor would render garbage. */
function assertCanvasMatches(doc: ProjectDocument, width: number, height: number): void {
  if (doc.canvas.width !== width || doc.canvas.height !== height) {
    throw new HttpError(422, "canvas_mismatch", "The project size doesn't match its image.");
  }
}

export async function listProjects(userId: string): Promise<ProjectSummary[]> {
  // Capped at MAX_PROJECTS_PER_USER, so a single page is enough and no pagination is needed.
  const rows = await db
    .select(SELECT)
    .from(projects)
    .innerJoin(storedImages, eq(storedImages.id, projects.sourceImageId))
    .where(eq(projects.ownerId, userId))
    .orderBy(desc(projects.updatedAt), desc(projects.id))
    .limit(MAX_PROJECTS_PER_USER);
  return rows.map(toSummary);
}

export async function getProject(userId: string, id: string): Promise<ProjectDetail> {
  return toDetail(await loadOwned(userId, id));
}

export async function createProject(
  userId: string,
  input: { name?: string; sourceImageId: string; document: ProjectDocument },
): Promise<ProjectDetail> {
  const [source] = await db
    .select({ id: storedImages.id, width: storedImages.width, height: storedImages.height })
    .from(storedImages)
    .where(and(eq(storedImages.id, input.sourceImageId), eq(storedImages.ownerId, userId)))
    .limit(1);
  if (!source) {
    throw new ApiError(422, "validation_error", "Some fields are invalid.", { sourceImageId: "Unknown image." });
  }
  assertCanvasMatches(input.document, source.width, source.height);

  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(projects).where(eq(projects.ownerId, userId));
  if (n >= MAX_PROJECTS_PER_USER) {
    throw new HttpError(409, "project_limit", `You can have at most ${MAX_PROJECTS_PER_USER} projects.`);
  }

  const [created] = await db
    .insert(projects)
    .values({
      ownerId: userId,
      name: input.name ?? "Untitled",
      sourceImageId: source.id,
      document: input.document,
    })
    .returning({ id: projects.id });
  if (!created) throw new Error("Insert returned no row");
  return getProject(userId, created.id);
}

/**
 * Save a new document. `expectedVersion` is the version the client last saw; if someone else
 * (another tab or device) saved since, nothing is overwritten and the caller gets a 412.
 */
export async function updateProject(
  userId: string,
  id: string,
  expectedVersion: number,
  input: { name?: string; document: ProjectDocument },
): Promise<ProjectDetail> {
  const current = await loadOwned(userId, id);
  assertCanvasMatches(input.document, current.width, current.height);

  // Compare-and-set in one statement, so two simultaneous saves cannot both win.
  const updated = await db
    .update(projects)
    .set({
      document: input.document,
      ...(input.name !== undefined && { name: input.name }),
      version: expectedVersion + 1,
      updatedAt: new Date(),
    })
    .where(and(eq(projects.id, id), eq(projects.ownerId, userId), eq(projects.version, expectedVersion)))
    .returning({ id: projects.id });

  if (updated.length === 0) {
    throw new HttpError(412, "version_conflict", "This project was changed somewhere else. Reload to get the latest version.");
  }
  return getProject(userId, id);
}

export async function renameProject(userId: string, id: string, name: string): Promise<ProjectSummary> {
  const updated = await db
    .update(projects)
    .set({ name }) // a rename is not a document change, so the version does not move
    .where(and(eq(projects.id, id), eq(projects.ownerId, userId)))
    .returning({ id: projects.id });
  if (updated.length === 0) throw notFound();
  return toSummary(await loadOwned(userId, id));
}

/** Replace the project's preview image. Does not change the document or its version. */
export async function setThumbnail(userId: string, id: string, input: Buffer): Promise<ProjectSummary> {
  const current = await loadOwned(userId, id);
  const image = await saveImage(userId, input, { output: "webp", maxDimension: 512, maxBytes: 1024 * 1024 });

  const oldKeys = await db.transaction(async (tx) => {
    await tx.update(projects).set({ thumbnailId: image.id }).where(eq(projects.id, id));
    return releaseImages(tx, [current.thumbnailId]);
  });
  await deleteFiles(oldKeys);
  return toSummary(await loadOwned(userId, id));
}

/**
 * Delete a project and the images only it used. Blocked while a submission is awaiting review, so
 * a moderator is never left reviewing something the author has already pulled. Published or
 * decided submissions are independent snapshots and are unaffected.
 */
export async function deleteProject(userId: string, id: string): Promise<void> {
  const keys = await db.transaction(async (tx) => {
    const [project] = await tx
      .select({ id: projects.id, sourceImageId: projects.sourceImageId, thumbnailId: projects.thumbnailId })
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.ownerId, userId)))
      .for("update")
      .limit(1);
    if (!project) throw notFound();

    const [pending] = await tx
      .select({ n: count() })
      .from(submissions)
      .where(and(eq(submissions.projectId, id), eq(submissions.status, "pending")));
    if (pending && pending.n > 0) {
      throw new HttpError(409, "has_pending_submissions", "Withdraw its pending submission before deleting this project.");
    }

    await tx.delete(projects).where(eq(projects.id, id)); // submissions.project_id becomes NULL
    return releaseImages(tx, [project.sourceImageId, project.thumbnailId]);
  });
  await deleteFiles(keys);
}
