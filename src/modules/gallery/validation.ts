import { z } from "zod";

// ------------------------------------------------------------------ tags
export const MAX_TAGS = 5;
const TAG_SHAPE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Canonical form of a tag: lowercase, spaces and underscores become hyphens, anything else that
 * is not a letter or digit is dropped. "Summer Vibes!" becomes "summer-vibes".
 */
export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");
}

export const isValidTag = (tag: string): boolean => tag.length >= 2 && tag.length <= 24 && TAG_SHAPE.test(tag);

// ----------------------------------------------------------- submissions
export const MAX_TITLE = 80;
export const MAX_DESCRIPTION = 500;

const tagList = z
  .array(z.string().max(60))
  .max(MAX_TAGS * 2, `Use at most ${MAX_TAGS} tags.`)
  .transform((tags) => [...new Set(tags.map(normalizeTag).filter((t) => t.length > 0))])
  .refine((tags) => tags.length <= MAX_TAGS, `Use at most ${MAX_TAGS} tags.`)
  .refine((tags) => tags.every(isValidTag), "Tags must be 2 to 24 letters, numbers, or hyphens.");

export const submissionFieldsSchema = z.object({
  title: z.string().trim().min(1, "Enter a title.").max(MAX_TITLE, `Use at most ${MAX_TITLE} characters.`),
  description: z.string().trim().max(MAX_DESCRIPTION, `Use at most ${MAX_DESCRIPTION} characters.`).default(""),
  tags: tagList.default([]),
  // Must be an explicit true: the author confirms they have read the content guidelines.
  guidelinesAccepted: z.literal(true, "You must accept the content guidelines."),
});

/**
 * Multipart fields arrive as strings. Decode them into the shape the schema expects:
 * `tags` is a JSON array, `guidelinesAccepted` is the string "true".
 */
export function decodeSubmissionFields(fields: Record<string, string>): unknown {
  let tags: unknown = [];
  if (fields.tags) {
    try {
      tags = JSON.parse(fields.tags);
    } catch {
      tags = "invalid"; // fails the array check with a field error
    }
  }
  return {
    title: fields.title ?? "",
    description: fields.description ?? "",
    tags,
    guidelinesAccepted: fields.guidelinesAccepted === "true",
  };
}

// --------------------------------------------------------------- listing
export const PAGE_SIZE_DEFAULT = 24;
export const PAGE_SIZE_MAX = 60;

export const gallerySortSchema = z.enum(["newest", "likes"]);
export type GallerySort = z.infer<typeof gallerySortSchema>;

/** A position in a listing: enough to resume strictly after it, even with ties. */
export interface Cursor {
  likes?: number; // only for sort=likes
  ts: string; // published_at, with microsecond precision
  id: string;
}

const cursorSchema = z.object({
  likes: z.number().int().min(0).optional(),
  ts: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  id: z.uuid(),
});

export const encodeCursor = (c: Cursor): string => Buffer.from(JSON.stringify(c)).toString("base64url");

/** Returns null for anything that is not a cursor we produced. */
export function decodeCursor(value: string): Cursor | null {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const clampPageSize = (n: number | undefined): number =>
  Math.min(PAGE_SIZE_MAX, Math.max(1, Number.isFinite(n) ? Math.floor(n as number) : PAGE_SIZE_DEFAULT));
