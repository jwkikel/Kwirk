import { z } from "zod";

export const REASON_MAX = 500;

// Plain text only. NUL bytes are rejected because Postgres cannot store them (it would be a 500).
const reason = z
  .string({ error: "Give a reason." })
  .trim()
  .min(1, "Give a reason.")
  .max(REASON_MAX, `Keep the reason under ${REASON_MAX} characters.`)
  .refine((v) => !v.includes("\u0000"), "The reason contains invalid characters.");

export { reason as reasonText };

/** Body for reject and unpublish: the author sees this text, so it is required. */
export const reasonBodySchema = z.object({ reason });

export const MOD_STATUSES = ["pending", "approved", "rejected", "withdrawn", "unpublished"] as const;

export const queueQuerySchema = z.object({
  status: z.enum(MOD_STATUSES).default("pending"),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

/** Dismissing needs no explanation, but one can be recorded. */
export const optionalReasonSchema = z.object({
  reason: reason.optional().nullable().transform((v) => v ?? null),
});

export const actionReportSchema = z.object({
  effect: z.enum(["remove_comment", "unpublish_submission"], { error: "Choose an action." }),
  reason,
});

export const REPORT_STATUSES = ["open", "dismissed", "actioned"] as const;

export const reportQueueQuerySchema = z.object({
  status: z.enum(REPORT_STATUSES).default("open"),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const logQuerySchema = z.object({
  action: z.enum(["approve", "reject", "unpublish", "remove_comment", "dismiss_report"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
