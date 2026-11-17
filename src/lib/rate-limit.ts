// Sliding-window rate limiting.
//
// `RateLimiter` is the in-memory implementation: per server process, which is right for a single
// instance, local development and tests. `createLimiter` (src/lib/limiter.ts) returns a Redis-backed
// limiter shared across instances when REDIS_URL is set. Both satisfy `Limiter`.

export interface RateLimitResult {
  ok: boolean;
  retryAfterSec: number;
}

export interface Limiter {
  /** Record an attempt for `key`; reports whether it is within the limit. */
  check(key: string): RateLimitResult | Promise<RateLimitResult>;
  /** Forget a key, e.g. after a successful login. */
  reset(key: string): void | Promise<void>;
}

export class RateLimiter implements Limiter {
  private hits = new Map<string, number[]>();
  private calls = 0;

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  check(key: string): RateLimitResult {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((h) => t - h < this.windowMs);

    if (++this.calls % 500 === 0) this.sweep(t);

    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? t;
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((oldest + this.windowMs - t) / 1000)) };
    }
    recent.push(t);
    this.hits.set(key, recent);
    return { ok: true, retryAfterSec: 0 };
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  private sweep(t: number): void {
    for (const [key, list] of this.hits) {
      if (list.every((h) => t - h >= this.windowMs)) this.hits.delete(key);
    }
  }
}
