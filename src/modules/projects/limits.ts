import { RateLimiter } from "@/lib/rate-limit";

const HOUR = 60 * 60_000;

// Kept on globalThis so dev hot-reloads do not reset the counters. Keyed by user id.
const g = globalThis as unknown as { __mfProjectLimiters?: Record<string, RateLimiter> };
g.__mfProjectLimiters ??= {
  upload: new RateLimiter(120, HOUR), // image uploads and thumbnails: each costs CPU and disk
  save: new RateLimiter(600, HOUR), // project creates and updates
  submit: new RateLimiter(10, HOUR), // gallery submissions: each one adds to a moderator's queue
};

export const projectLimiters = g.__mfProjectLimiters as Record<"upload" | "save" | "submit", RateLimiter>;
