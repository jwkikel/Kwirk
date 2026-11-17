import { createLimiter } from "@/lib/limiter";
import type { Limiter } from "@/lib/rate-limit";

const HOUR = 60 * 60_000;

// Per signed-in user, kept on globalThis so dev hot-reloads do not reset the counters.
const g = globalThis as unknown as { __mfSocialLimiters?: Record<string, Limiter> };
g.__mfSocialLimiters ??= {
  like: createLimiter("like", 300, HOUR), // likes and unlikes
  comment: createLimiter("comment", 30, HOUR), // new comments
  report: createLimiter("report", 20, HOUR), // reports: each one lands in a moderator's queue
};

export const socialLimiters = g.__mfSocialLimiters as Record<"like" | "comment" | "report", Limiter>;
