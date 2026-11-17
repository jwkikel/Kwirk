import { z } from "zod";

export const COMMENT_MAX = 1000;
export const REPORT_NOTE_MAX = 500;
export const REPORT_CATEGORIES = ["spam", "inappropriate", "copyright", "other"] as const;

// Plain text only: stored and rendered as text, never as HTML. NUL is refused because Postgres
// cannot store it (it would surface as a 500).
const noNul = (v: string) => !v.includes("\u0000");

export const commentBodySchema = z.object({
  body: z
    .string({ error: "Write a comment." })
    .trim()
    .min(1, "Write a comment.")
    .max(COMMENT_MAX, `Keep comments under ${COMMENT_MAX} characters.`)
    .refine(noNul, "The comment contains invalid characters."),
});

export const reportBodySchema = z.object({
  category: z.enum(REPORT_CATEGORIES, { error: "Choose a reason for the report." }),
  note: z
    .string()
    .trim()
    .max(REPORT_NOTE_MAX, `Keep the note under ${REPORT_NOTE_MAX} characters.`)
    .refine(noNul, "The note contains invalid characters.")
    .default(""),
});

export const commentListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
