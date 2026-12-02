import { and, count, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { projects, submissionTags, submissions, tags } from "@/db/schema";
import { MAX_UPLOAD_BYTES } from "@/editor/limits";
import { HttpError } from "@/lib/authz";
import { getAdvisoryScanner } from "@/modules/images/scan";
import { deleteFiles, imageUrl, releaseImages, saveImage } from "@/modules/images/service";
import { type SubmissionStatus, assertTransition } from "@/lib/submission-state";

// Owner-side submission workflow: create (pending), list, view, withdraw. Moderator decisions
// (approve, reject, unpublish) belong to the moderation module.

export const MAX_PENDING_PER_USER = 10;
const THUMBNAIL_SIZE = 480;

export interface MySubmission {
  id: string;
  title: string;
  description: string;
  status: SubmissionStatus;
  statusReason: string | null;
  submittedAt: Date;
  decidedAt: Date | null;
  publishedAt: Date | null;
  imageUrl: string;
  thumbnailUrl: string;
  tags: string[];
  likeCount: number;
  commentCount: number;
  /** The project it was made from, or null once that project has been deleted. */
  project: { id: string; name: string } | null;
}

const notFound = () => new HttpError(404, "not_found", "Submission not found.");

const COLUMNS = {
  id: submissions.id,
  title: submissions.title,
  description: submissions.description,
  status: submissions.status,
  statusReason: submissions.statusReason,
  submittedAt: submissions.submittedAt,
  decidedAt: submissions.decidedAt,
  publishedAt: submissions.publishedAt,
  snapshotImageId: submissions.snapshotImageId,
  thumbnailImageId: submissions.thumbnailImageId,
  likeCount: submissions.likeCount,
  commentCount: submissions.commentCount,
  projectId: projects.id,
  projectName: projects.name,
};

type Row = {
  id: string;
  title: string;
  description: string;
  status: SubmissionStatus;
  statusReason: string | null;
  submittedAt: Date;
  decidedAt: Date | null;
  publishedAt: Date | null;
  snapshotImageId: string;
  thumbnailImageId: string | null;
  likeCount: number;
  commentCount: number;
  projectId: string | null;
  projectName: string | null;
};

const toDto = (r: Row, tagNames: string[]): MySubmission => ({
  id: r.id,
  title: r.title,
  description: r.description,
  status: r.status,
  statusReason: r.statusReason,
  submittedAt: r.submittedAt,
  decidedAt: r.decidedAt,
  publishedAt: r.publishedAt,
  imageUrl: imageUrl(r.snapshotImageId),
  thumbnailUrl: imageUrl(r.thumbnailImageId ?? r.snapshotImageId),
  tags: tagNames,
  likeCount: r.likeCount,
  commentCount: r.commentCount,
  project: r.projectId && r.projectName !== null ? { id: r.projectId, name: r.projectName } : null,
});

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

/** Delete images that were stored for a submission that never got created. */
async function discardImages(ids: string[]): Promise<void> {
  const keys = await db.transaction((tx) => releaseImages(tx, ids));
  await deleteFiles(keys);
}

function mapPendingConflict(e: unknown): unknown {
  const pg = ((e as { cause?: unknown })?.cause ?? e) as { code?: string; constraint_name?: string };
  if (pg?.code === "23505" && pg.constraint_name === "submissions_one_pending_per_project") {
    return new HttpError(409, "already_pending", "This project already has a submission waiting for review.");
  }
  return e;
}

export async function createSubmission(
  userId: string,
  projectId: string,
  fields: { title: string; description: string; tags: string[] },
  snapshot: Buffer,
): Promise<MySubmission> {
  // Cheap checks first, so a request that will be refused never costs image processing.
  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, userId)))
    .limit(1);
  if (!project) throw new HttpError(404, "not_found", "Project not found.");

  const [pending] = await db
    .select({ n: count() })
    .from(submissions)
    .where(and(eq(submissions.authorId, userId), eq(submissions.status, "pending")));
  if (pending && pending.n >= MAX_PENDING_PER_USER) {
    throw new HttpError(409, "too_many_pending", `You can have at most ${MAX_PENDING_PER_USER} submissions waiting for review.`);
  }
  const [already] = await db
    .select({ id: submissions.id })
    .from(submissions)
    .where(and(eq(submissions.projectId, projectId), eq(submissions.status, "pending")))
    .limit(1);
  if (already) throw mapPendingConflict({ code: "23505", constraint_name: "submissions_one_pending_per_project" });

  // The snapshot is what moderators review and what the gallery shows. Both it and the grid
  // thumbnail are re-encoded server-side from the uploaded bytes.
  const full = await saveImage(userId, snapshot);
  let thumb;
  try {
    thumb = await saveImage(userId, snapshot, {
      output: "webp",
      maxDimension: THUMBNAIL_SIZE,
      maxBytes: MAX_UPLOAD_BYTES,
    });
  } catch (e) {
    await discardImages([full.id]);
    throw e;
  }

  // Advisory screening: flags the submission for moderators, never blocks it, never fails the request.
  let scanFlags: string[] | null = null;
  try {
    const scanner = await getAdvisoryScanner();
    if (scanner) scanFlags = await scanner.flags(snapshot);
  } catch (e) {
    console.warn("[scan] advisory screening failed; submission left unflagged:", e instanceof Error ? e.message : e);
  }

  try {
    const id = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(submissions)
        .values({
          projectId,
          scanFlags,
          authorId: userId,
          snapshotImageId: full.id,
          thumbnailImageId: thumb.id,
          title: fields.title,
          description: fields.description,
        })
        .returning({ id: submissions.id });
      if (!created) throw new Error("Insert returned no row");

      if (fields.tags.length > 0) {
        await tx.insert(tags).values(fields.tags.map((name) => ({ name }))).onConflictDoNothing();
        const rows = await tx.select({ id: tags.id }).from(tags).where(inArray(tags.name, fields.tags));
        await tx.insert(submissionTags).values(rows.map((t) => ({ submissionId: created.id, tagId: t.id })));
      }
      return created.id;
    });
    return getMySubmission(userId, id);
  } catch (e) {
    await discardImages([full.id, thumb.id]); // lost a race, or the insert failed: leave nothing behind
    throw mapPendingConflict(e);
  }
}

export async function listMySubmissions(
  userId: string,
  options: { status?: SubmissionStatus; limit?: number; offset?: number } = {},
): Promise<{ items: MySubmission[]; total: number }> {
  const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  const where = and(eq(submissions.authorId, userId), options.status ? eq(submissions.status, options.status) : undefined);

  const [totalRow] = await db.select({ n: count() }).from(submissions).where(where);
  const rows = await db
    .select(COLUMNS)
    .from(submissions)
    .leftJoin(projects, eq(projects.id, submissions.projectId))
    .where(where)
    .orderBy(desc(submissions.submittedAt), desc(submissions.id))
    .limit(limit)
    .offset(Math.max(0, options.offset ?? 0));

  const tagMap = await tagsFor(rows.map((r) => r.id));
  return { items: rows.map((r) => toDto(r, tagMap.get(r.id) ?? [])), total: totalRow?.n ?? 0 };
}

/** The author's view of one submission, in any status. Other people's are simply "not found". */
export async function getMySubmission(userId: string, id: string): Promise<MySubmission> {
  const [row] = await db
    .select(COLUMNS)
    .from(submissions)
    .leftJoin(projects, eq(projects.id, submissions.projectId))
    .where(and(eq(submissions.id, id), eq(submissions.authorId, userId)))
    .limit(1);
  if (!row) throw notFound();
  return toDto(row, (await tagsFor([row.id])).get(row.id) ?? []);
}

/** Pull a submission back before a moderator has decided on it. */
export async function withdrawSubmission(userId: string, id: string): Promise<MySubmission> {
  const current = await getMySubmission(userId, id); // 404 for other people's

  try {
    assertTransition(current.status, "withdrawn");
  } catch {
    throw new HttpError(409, "invalid_transition", `A ${current.status} submission can't be withdrawn.`);
  }

  // Conditional update: if a moderator decided in the meantime, this changes nothing.
  const updated = await db
    .update(submissions)
    .set({ status: "withdrawn" })
    .where(and(eq(submissions.id, id), eq(submissions.authorId, userId), eq(submissions.status, "pending")))
    .returning({ id: submissions.id });
  if (updated.length === 0) {
    throw new HttpError(409, "invalid_transition", "This submission was just decided and can't be withdrawn.");
  }
  return getMySubmission(userId, id);
}
