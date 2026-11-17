import { z } from "zod";
import { reasonText } from "@/modules/moderation/validation";

export const ROLE_VALUES = ["user", "moderator", "admin"] as const;
export const MAX_SUSPENSION_MS = 5 * 365 * 24 * 60 * 60 * 1000;

const optionalReason = reasonText.optional().nullable().transform((v) => v ?? null);

export const roleBodySchema = z.object({
  role: z.enum(ROLE_VALUES, { error: "Choose a role." }),
  reason: optionalReason,
});

export const suspendBodySchema = z.object({
  reason: reasonText,
  /** When it ends; omitted or null means until an admin lifts it. Must be in the future. */
  endsAt: z.iso
    .datetime({ offset: true, error: "Enter a valid end date." })
    .optional()
    .nullable()
    .transform((v) => (v ? new Date(v) : null))
    .refine((d) => d === null || d.getTime() > Date.now(), "The end must be in the future.")
    .refine((d) => d === null || d.getTime() - Date.now() <= MAX_SUSPENSION_MS, "A suspension can last at most 5 years."),
});

const bool = z.enum(["true", "false"]).transform((v) => v === "true");

export const userQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  role: z.enum(ROLE_VALUES).optional(),
  includeDeleted: bool.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const AUDIT_ACTIONS = [
  "approve",
  "reject",
  "unpublish",
  "remove_comment",
  "dismiss_report",
  "suspend",
  "lift_suspension",
  "role_change",
  "asset_update",
] as const;

export const auditQuerySchema = z.object({
  actor: z.uuid({ error: "Actor must be a user id." }).optional(),
  action: z.enum(AUDIT_ACTIONS).optional(),
  target: z.uuid({ error: "Target must be an id." }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const assetQuerySchema = z.object({
  kind: z.enum(["stamp", "effect", "frame"]).optional(),
  category: z.string().trim().max(30).optional(),
});

const plain = (v: string) => !v.includes("\u0000");

export const assetPatchSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a name.").max(40, "Keep the name under 40 characters.").refine(plain, "Invalid characters.").optional(),
    category: z.string().trim().min(1, "Enter a category.").max(30, "Keep the category under 30 characters.").refine(plain, "Invalid characters.").optional(),
    active: z.boolean({ error: "Active must be true or false." }).optional(),
  })
  .refine((v) => v.name !== undefined || v.category !== undefined || v.active !== undefined, "Nothing to change.");
