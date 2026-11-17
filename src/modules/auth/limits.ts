import { RateLimiter } from "@/lib/rate-limit";

const MIN = 60_000;
const HOUR = 60 * MIN;

// Kept on globalThis so dev hot-reloads do not silently reset the counters.
const g = globalThis as unknown as { __mfLimiters?: Record<string, RateLimiter> };
g.__mfLimiters ??= {
  loginPerAccount: new RateLimiter(10, 15 * MIN), // key: ip|email, slows password guessing
  loginPerIp: new RateLimiter(50, 15 * MIN), // key: ip, slows credential stuffing
  register: new RateLimiter(10, HOUR),
  resetRequest: new RateLimiter(5, HOUR),
  resetConfirm: new RateLimiter(20, HOUR),
};

export const limiters = g.__mfLimiters as Record<
  "loginPerAccount" | "loginPerIp" | "register" | "resetRequest" | "resetConfirm",
  RateLimiter
>;
