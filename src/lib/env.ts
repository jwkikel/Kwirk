import { z } from "zod";

// Startup configuration check. In production the server refuses to start with a missing or
// unsafe setting, and says exactly what is wrong, instead of failing later on a user's request
// (for example by silently dropping password-reset emails).

const url = (schemes: string[]) =>
  z.string().refine((v) => {
    try {
      return schemes.includes(new URL(v).protocol.replace(":", ""));
    } catch {
      return false;
    }
  }, `must be a URL starting with ${schemes.join(" or ")}`);

/**
 * The address in `Name <addr@host>` (or a bare address), lower-cased, or null when it is not a usable
 * public sender: no domain with a dot, or one that can never receive mail (localhost, .invalid,
 * .local, .localhost).
 */
export function mailFromAddress(value: string): string | null {
  const text = value.trim();
  const m = /<([^<>\s]+)>\s*$/.exec(text) ?? /^([^\s<>]+)$/.exec(text);
  const address = m?.[1]?.toLowerCase();
  if (!address || !/^[^\s@<>",]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(address)) return null;
  if (/\.(invalid|local|localhost)$/.test(address)) return null;
  return address;
}

const productionSchema = z
  .object({
    DATABASE_URL: url(["postgres", "postgresql"]),
    APP_URL: url(["https"]),
    SMTP_URL: url(["smtp", "smtps"]),
    MAIL_FROM: z
      .string({ error: "must be set, e.g. Your Site <no-reply@your-domain.com>" })
      .refine(
        (v) => mailFromAddress(v) !== null,
        "must contain a real sender address on your own domain, e.g. Your Site <no-reply@your-domain.com> (mail from localhost or an invalid domain is rejected by receivers)",
      ),
    IMAGE_STORAGE: z.enum(["local", "s3"]).default("local"),
    S3_BUCKET: z.string().optional(),
    S3_ACCESS_KEY: z.string().optional(),
    S3_SECRET_KEY: z.string().optional(),
    TRUSTED_PROXY_HOPS: z.string().regex(/^\d+$/, "must be a whole number (0 to ignore forwarding headers)").default("1"),
    REDIS_URL: url(["redis", "rediss"]).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.IMAGE_STORAGE === "s3") {
      for (const key of ["S3_BUCKET", "S3_ACCESS_KEY", "S3_SECRET_KEY"] as const) {
        if (!env[key]) ctx.addIssue({ code: "custom", path: [key], message: "is required when IMAGE_STORAGE=s3" });
      }
    }
  });

/** Problems with the production configuration, as readable lines. Empty means fine. */
export function configProblems(env: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  const result = productionSchema.safeParse(env);
  if (!result.success) {
    for (const issue of result.error.issues) problems.push(`${issue.path.join(".") || "config"}: ${issue.message}`);
  }
  // Warnings that are not fatal on their own but matter at scale are reported by `configWarnings`.
  return problems;
}

/** Things worth knowing about that don't stop the server from starting. */
export function configWarnings(env: Record<string, string | undefined>): string[] {
  const warnings: string[] = [];
  if (!env.REDIS_URL) warnings.push("REDIS_URL is not set: rate limits are per server process, so they weaken with more than one instance.");
  if ((env.IMAGE_STORAGE ?? "local") === "local") warnings.push("IMAGE_STORAGE=local: images live on this server's disk, so run a single instance or switch to s3.");
  if (!env.CRON_SECRET) warnings.push("CRON_SECRET is not set: the maintenance endpoint is disabled, so orphaned uploads and expired tokens are never cleaned up.");
  if (!env.OPENAI_API_KEY) warnings.push("OPENAI_API_KEY is not set: submissions are not screened automatically, so moderators see no content flags.");
  return warnings;
}

/** Throws with a full list when the production configuration is unusable. */
export function assertProductionConfig(env: Record<string, string | undefined> = process.env): void {
  const problems = configProblems(env);
  if (problems.length > 0) {
    throw new Error(`Invalid production configuration:\n  - ${problems.join("\n  - ")}`);
  }
}
