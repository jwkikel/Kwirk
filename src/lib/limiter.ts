import { createHash, randomUUID } from "node:crypto";
import Redis from "ioredis";
import { logError } from "./log";
import { type Limiter, RateLimiter, type RateLimitResult } from "./rate-limit";

// Rate limiters shared across server instances through Redis, with the in-memory limiter as the
// fallback when REDIS_URL is not set or Redis is unreachable. Falling back means limits become
// per-process for a while rather than the site refusing every request, which is the safer failure
// for an anti-abuse control.

// One sorted set per key holds a score per attempt (the time, from Redis's own clock so instances
// agree). The script trims old attempts, then either refuses or records the new one, atomically.
const SLIDING_WINDOW = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
local max = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
if redis.call('ZCARD', KEYS[1]) >= max then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return {0, math.max(1, math.ceil((tonumber(oldest[2]) + window - now) / 1000))}
end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return {1, 0}
`;

let client: Redis | undefined;

/** The shared connection, or null when Redis is not configured. Commands fail fast when it is down. */
export function getRedis(): Redis | null {
  const url = process.env.REDIS_URL;
  if (!url) return null;
  if (!client) {
    client = new Redis(url, {
      maxRetriesPerRequest: 1,
      // Commands issued while the connection is still being established wait in the queue (the very
      // first request after boot), but never longer than the command timeout, so a Redis outage
      // costs each request at most this long before the in-memory fallback takes over.
      enableOfflineQueue: true,
      commandTimeout: 750,
      retryStrategy: (n) => Math.min(n * 200, 5000),
    });
    client.on("error", () => undefined); // reported where commands fail; avoids unhandled 'error' events
  }
  return client;
}

export async function closeRedis(): Promise<void> {
  const c = client;
  client = undefined;
  await c?.quit().catch(() => c.disconnect());
}

let lastWarn = 0;
function warnDegraded(e: unknown): void {
  const now = Date.now();
  if (now - lastWarn < 60_000) return;
  lastWarn = now;
  // At most once a minute. While this fires, limits are per server process, so they are weaker.
  logError("redis_unavailable", e, { effect: "per-process rate limits" });
}

class RedisLimiter implements Limiter {
  private readonly fallback: RateLimiter;

  constructor(
    private readonly redis: Redis,
    private readonly name: string,
    private readonly max: number,
    private readonly windowMs: number,
  ) {
    this.fallback = new RateLimiter(max, windowMs);
  }

  // Keys can contain emails and addresses; store only a digest of them.
  private key(raw: string): string {
    return `mf:rl:${this.name}:${createHash("sha256").update(raw).digest("hex").slice(0, 32)}`;
  }

  async check(raw: string): Promise<RateLimitResult> {
    try {
      const [ok, retry] = (await this.redis.eval(SLIDING_WINDOW, 1, this.key(raw), this.windowMs, this.max, randomUUID())) as [number, number];
      return ok === 1 ? { ok: true, retryAfterSec: 0 } : { ok: false, retryAfterSec: Number(retry) };
    } catch (e) {
      warnDegraded(e);
      return this.fallback.check(raw);
    }
  }

  async reset(raw: string): Promise<void> {
    this.fallback.reset(raw);
    try {
      await this.redis.del(this.key(raw));
    } catch (e) {
      warnDegraded(e);
    }
  }
}

/** A limiter named `name`, shared through Redis when configured, otherwise per process. */
export function createLimiter(name: string, max: number, windowMs: number): Limiter {
  const redis = getRedis();
  return redis ? new RedisLimiter(redis, name, max, windowMs) : new RateLimiter(max, windowMs);
}
