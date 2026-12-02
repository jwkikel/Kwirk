import { z } from "zod";
import { SITE_SLUG } from "@/lib/brand";

// Rules favour length over composition: min 10 characters, generous max (the max bounds the
// cost of hashing), and no forced symbols or digits.
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

const RESERVED_NAMES = new Set([
  "admin",
  "administrator",
  "moderator",
  "mod",
  "support",
  "system",
  "staff",
  "root",
  "deleted",
]);

export const emailSchema = z
  .string()
  .trim()
  .max(254)
  .toLowerCase()
  .pipe(z.email("Enter a valid email address."));

export const displayNameSchema = z
  .string()
  .trim()
  .min(3, "Display name must be at least 3 characters.")
  .max(30, "Display name must be at most 30 characters.")
  .regex(/^[A-Za-z0-9_-]+$/, "Use only letters, numbers, underscores, and hyphens.")
  .refine((n) => !RESERVED_NAMES.has(n.toLowerCase()), "That display name is reserved.")
  // The product's own name, however it is punctuated ("Some-Name", "some_name" and "SOMENAME" all
  // count as the same name), so nobody can pose as the site.
  .refine((n) => n.toLowerCase().replace(/[^a-z0-9]/g, "") !== SITE_SLUG, "That display name is reserved.")
  .refine((n) => !/^deleted-/i.test(n), "That display name is reserved.");

export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN, `Password must be at least ${PASSWORD_MIN} characters.`)
  .max(PASSWORD_MAX, `Password must be at most ${PASSWORD_MAX} characters.`);

// Existing passwords are only length-bounded on input, never rule-checked, so old accounts can sign in.
const existingPassword = z.string().min(1, "Enter your password.").max(PASSWORD_MAX);

export const registerSchema = z.object({
  email: emailSchema,
  displayName: displayNameSchema,
  password: newPasswordSchema,
});

export const loginSchema = z.object({
  email: z.string().trim().max(254).toLowerCase(),
  password: existingPassword,
});

export const patchMeSchema = z
  .object({
    displayName: displayNameSchema.optional(),
    email: emailSchema.optional(),
    currentPassword: existingPassword.optional(),
  })
  .refine((v) => v.displayName !== undefined || v.email !== undefined, {
    message: "Nothing to update.",
  });

export const changePasswordSchema = z.object({
  currentPassword: existingPassword,
  newPassword: newPasswordSchema,
});

export const resetRequestSchema = z.object({ email: z.string().trim().max(254).toLowerCase() });

export const resetConfirmSchema = z.object({
  token: z.string().min(20).max(200),
  newPassword: newPasswordSchema,
});

export const deleteMeSchema = z.object({ password: existingPassword });

/**
 * Validate a post-login redirect target. Only same-site relative paths are allowed, which
 * prevents open-redirect abuse via `?next=https://evil.example` or `//evil.example`.
 */
export function safeNext(value: string | null | undefined, fallback = "/"): string {
  if (!value || value.length > 500) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback;
  return value;
}
