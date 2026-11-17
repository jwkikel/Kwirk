// In-memory sliding-window limiter. It is per server process, which is adequate for a single
// instance and local development. Before running multiple instances, back it with the Redis
// store from the tech-stack doc, keeping this same interface.

export interface RateLimitResult {
  ok: boolean;
  retryAfterSec: number;
}

export class RateLimiter {
  private hits = new Map<string, number[]>();
  private calls = 0;

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Record an attempt for `key`; reports whether it is within the limit. */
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

  /** Forget a key, e.g. after a successful login. */
  reset(key: string): void {
    this.hits.delete(key);
  }

  private sweep(t: number): void {
    for (const [key, list] of this.hits) {
      if (list.every((h) => t - h >= this.windowMs)) this.hits.delete(key);
    }
  }
}
