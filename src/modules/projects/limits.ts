import { createLimiter } from "@/lib/limiter";
import type { Limiter } from "@/lib/rate-limit";

const HOUR = 60 * 60_000;

// Kept on globalThis so dev hot-reloads do not reset the counters. Keyed by user id.
const g = globalThis as unknown as { __mfProjectLimiters?: Record<string, Limiter> };
g.__mfProjectLimiters ??= {
  upload: createLimiter("upload", 120, HOUR), // image uploads and thumbnails: each costs CPU and disk
  save: createLimiter("save", 600, HOUR), // project creates and updates
  submit: createLimiter("submit", 10, HOUR), // gallery submissions: each one adds to a moderator's queue
};

export const projectLimiters = g.__mfProjectLimiters as Record<"upload" | "save" | "submit", Limiter>;
