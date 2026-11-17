import { type SQL, and, count, desc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { storedImages, submissionTags, submissions, tags, users } from "@/db/schema";
import { HttpError } from "@/lib/authz";
import { imageUrl } from "@/modules/images/service";
import {
  type GallerySort,
  clampPageSize,
  decodeCursor,
  encodeCursor,
  normalizeTag,
} from "./validation";
import { publiclyVisible } from "./visibility";

// Public, read-only queries. Everything here goes through publiclyVisible(), and the DTOs
// deliberately contain no email, no storage keys, and no internal ids beyond what URLs need.

export interface GalleryItem {
  id: string;
  title: string;
  description: string;
  imageUrl: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  author: { id: string; displayName: string };
  tags: string[];
  likeCount: number;
  commentCount: number;
  publishedAt: Date;
}

export interface GalleryPage {
  items: GalleryItem[];
  nextCursor: string | null;
}

const CURSOR_TS = sql<string>`to_char(${submissions.publishedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const COLUMNS = {
  id: submissions.id,
  title: submissions.title,
  description: submissions.description,
  snapshotImageId: submissions.snapshotImageId,
  thumbnailImageId: submissions.thumbnailImageId,
  likeCount: submissions.likeCount,
  commentCount: submissions.commentCount,
  publishedAt: submissions.publishedAt,
  authorId: users.id,
  authorName: users.displayName,
  width: storedImages.width,
  height: storedImages.height,
  cursorTs: CURSOR_TS,
};

type Row = {
  id: string;
  title: string;
  description: string;
  snapshotImageId: string;
  thumbnailImageId: string | null;
  likeCount: number;
  commentCount: number;
  publishedAt: Date | null;
  authorId: string;
  authorName: string;
  width: number;
  height: number;
  cursorTs: string;
};

const base = () =>
  db
    .select(COLUMNS)
    .from(submissions)
    .innerJoin(users, eq(users.id, submissions.authorId))
    .innerJoin(storedImages, eq(storedImages.id, submissions.snapshotImageId));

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

function toItem(r: Row, tagNames: string[]): GalleryItem {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    imageUrl: imageUrl(r.snapshotImageId),
    thumbnailUrl: imageUrl(r.thumbnailImageId ?? r.snapshotImageId),
    width: r.width,
    height: r.height,
    author: { id: r.authorId, displayName: r.authorName },
    tags: tagNames,
    likeCount: r.likeCount,
    commentCount: r.commentCount,
    publishedAt: r.publishedAt as Date, // never null: publiclyVisible() requires it
  };
}

export interface ListOptions {
  sort?: GallerySort;
  tag?: string;
  authorId?: string;
  limit?: number;
  cursor?: string;
}

/**
 * One page of the public gallery. Pagination is keyset-based on (sort key, published_at, id), so
 * pages stay stable when items are added or removed between requests, and ties never repeat or
 * skip an item.
 */
export async function listGallery(options: ListOptions = {}): Promise<GalleryPage> {
  const sort = options.sort ?? "newest";
  const limit = clampPageSize(options.limit);
  const conditions: SQL[] = [publiclyVisible()!];

  if (options.tag !== undefined) {
    const tag = normalizeTag(options.tag);
    conditions.push(
      exists(
        db
          .select({ x: sql`1` })
          .from(submissionTags)
          .innerJoin(tags, eq(tags.id, submissionTags.tagId))
          .where(and(eq(submissionTags.submissionId, submissions.id), eq(tags.name, tag))),
      ),
    );
  }
  if (options.authorId) conditions.push(eq(submissions.authorId, options.authorId));

  if (options.cursor) {
    const c = decodeCursor(options.cursor);
    if (!c || (sort === "likes") !== (c.likes !== undefined)) {
      throw new HttpError(400, "invalid_cursor", "That page link is no longer valid.");
    }
    conditions.push(
      sort === "likes"
        ? sql`(${submissions.likeCount}, ${submissions.publishedAt}, ${submissions.id}) < (${c.likes}, ${c.ts}::timestamptz, ${c.id}::uuid)`
        : sql`(${submissions.publishedAt}, ${submissions.id}) < (${c.ts}::timestamptz, ${c.id}::uuid)`,
    );
  }

  const order =
    sort === "likes"
      ? [desc(submissions.likeCount), desc(submissions.publishedAt), desc(submissions.id)]
      : [desc(submissions.publishedAt), desc(submissions.id)];

  const rows = await base()
    .where(and(...conditions))
    .orderBy(...order)
    .limit(limit + 1); // one extra row tells us whether another page exists

  const page = rows.slice(0, limit);
  const tagMap = await tagsFor(page.map((r) => r.id));
  const last = page[page.length - 1];
  return {
    items: page.map((r) => toItem(r, tagMap.get(r.id) ?? [])),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ ...(sort === "likes" && { likes: last.likeCount }), ts: last.cursorTs, id: last.id })
        : null,
  };
}

/** A single public item, or null when it does not exist or is not approved. */
export async function getGalleryItem(id: string): Promise<GalleryItem | null> {
  const [row] = await base()
    .where(and(eq(submissions.id, id), publiclyVisible()))
    .limit(1);
  if (!row) return null;
  return toItem(row, (await tagsFor([row.id])).get(row.id) ?? []);
}

export interface TagCount {
  name: string;
  count: number;
}

/** Tags in use on approved submissions, most used first. Never reveals tags from private work. */
export async function listTags(prefix = "", limit = 10): Promise<TagCount[]> {
  const q = normalizeTag(prefix);
  // normalizeTag leaves only [a-z0-9-], so the prefix cannot contain LIKE wildcards.
  const rows = await db
    .select({ name: tags.name, n: count() })
    .from(tags)
    .innerJoin(submissionTags, eq(submissionTags.tagId, tags.id))
    .innerJoin(submissions, eq(submissions.id, submissionTags.submissionId))
    .where(and(publiclyVisible(), sql`${tags.name} like ${q + "%"}`))
    .groupBy(tags.name)
    .orderBy(desc(count()), tags.name)
    .limit(Math.min(limit, 50));
  return rows.map((r) => ({ name: r.name, count: r.n }));
}

export interface AuthorProfile {
  id: string;
  displayName: string;
  memberSince: Date;
  approvedCount: number;
}

/**
 * A public author profile. Only people with at least one approved item have one, so profiles
 * cannot be used to discover who has an account, and deleted accounts have none.
 */
export async function getAuthorProfile(userId: string): Promise<AuthorProfile | null> {
  const [user] = await db
    .select({ id: users.id, displayName: users.displayName, createdAt: users.createdAt })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);
  if (!user) return null;
  const [row] = await db
    .select({ n: count() })
    .from(submissions)
    .where(and(eq(submissions.authorId, userId), publiclyVisible()));
  if (!row || row.n === 0) return null;
  return { id: user.id, displayName: user.displayName, memberSince: user.createdAt, approvedCount: row.n };
}
