import { createLimiter } from "@/lib/limiter";
import type { Limiter } from "@/lib/rate-limit";

const MIN = 60_000;
const HOUR = 60 * MIN;

// Kept on globalThis so dev hot-reloads do not silently reset the counters. Shared across
// instances through Redis when REDIS_URL is set (see src/lib/limiter.ts).
const g = globalThis as unknown as { __mfLimiters?: Record<string, Limiter> };
g.__mfLimiters ??= {
  loginPerAccount: createLimiter("login-account", 10, 15 * MIN), // key: ip|email, slows password guessing
  loginPerIp: createLimiter("login-ip", 50, 15 * MIN), // key: ip, slows credential stuffing
  register: createLimiter("register", 10, HOUR),
  resetRequest: createLimiter("reset-request", 5, HOUR),
  resetConfirm: createLimiter("reset-confirm", 20, HOUR),
  verifyRequest: createLimiter("verify-request", 5, HOUR), // key: user id; each sends an email
  verifyConfirm: createLimiter("verify-confirm", 20, HOUR), // key: ip
};

export const limiters = g.__mfLimiters as Record<
  "loginPerAccount" | "loginPerIp" | "register" | "resetRequest" | "resetConfirm" | "verifyRequest" | "verifyConfirm",
  Limiter
>;
