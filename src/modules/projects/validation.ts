import { z } from "zod";
import { projectDocumentSchema } from "@/editor/document";

export const projectNameSchema = z.string().trim().min(1, "Enter a name.").max(80, "Use at most 80 characters.");

export const createProjectSchema = z.object({
  name: projectNameSchema.optional(),
  sourceImageId: z.uuid("Unknown image."),
  document: projectDocumentSchema,
});

export const updateProjectSchema = z.object({
  name: projectNameSchema.optional(),
  document: projectDocumentSchema,
});

export const renameProjectSchema = z.object({ name: projectNameSchema });

/** Documents are bounded by the schema (200 layers, 20 effects); this caps the request body. */
export const MAX_DOCUMENT_BODY_BYTES = 256 * 1024;

/**
 * Parse an If-Match header such as `"3"`, `W/"3"` or `3` into a version number.
 * Returns null when it is absent or malformed.
 */
export function parseIfMatch(header: string | null): number | null {
  if (!header) return null;
  const m = /^\s*(?:W\/)?"?(\d{1,9})"?\s*$/.exec(header);
  return m?.[1] ? Number(m[1]) : null;
}
