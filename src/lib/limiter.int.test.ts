import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeRedis, createLimiter, getRedis } from "./limiter";

// Needs Redis (npm run services:up). Uses database 15 and flushes it, never the default one.
const TEST_REDIS = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const name = () => `t${Date.now()}-${n++}`; // a fresh namespace per test

beforeAll(() => {
  process.env.REDIS_URL = TEST_REDIS;
});
beforeEach(async () => {
  process.env.REDIS_URL = TEST_REDIS;
  await closeRedis();
  await getRedis()!.flushdb();
});
afterAll(async () => {
  process.env.REDIS_URL = TEST_REDIS; // the last test points it at a dead address
  await closeRedis();
  await getRedis()?.flushdb();
  await closeRedis();
  delete process.env.REDIS_URL;
});

describe("Redis rate limiter", () => {
  it("allows up to the maximum, then refuses with a retry time", async () => {
    const l = createLimiter(name(), 3, 60_000);
    for (let i = 0; i < 3; i++) expect(await l.check("k")).toEqual({ ok: true, retryAfterSec: 0 });
    const blocked = await l.check("k");
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(blocked.retryAfterSec).toBeLessThanOrEqual(60);
  });

  it("keeps keys independent, and reset forgets one", async () => {
    const l = createLimiter(name(), 1, 60_000);
    expect((await l.check("a")).ok).toBe(true);
    expect((await l.check("a")).ok).toBe(false);
    expect((await l.check("b")).ok).toBe(true);
    await l.reset("a");
    expect((await l.check("a")).ok).toBe(true);
  });

  it("is a sliding window: attempts age out", async () => {
    const l = createLimiter(name(), 2, 1200);
    await l.check("k");
    await l.check("k");
    expect((await l.check("k")).ok).toBe(false);
    await sleep(1400);
    expect((await l.check("k")).ok).toBe(true);
  });

  it("is shared between server instances", async () => {
    const nm = name();
    const server1 = createLimiter(nm, 4, 60_000);
    const server2 = createLimiter(nm, 4, 60_000); // a second process would build the same limiter
    for (let i = 0; i < 2; i++) await server1.check("user");
    for (let i = 0; i < 2; i++) expect((await server2.check("user")).ok).toBe(true);
    expect((await server1.check("user")).ok).toBe(false);
    expect((await server2.check("user")).ok).toBe(false);
  });

  it("counts exactly under concurrency", async () => {
    const l = createLimiter(name(), 10, 60_000);
    const results = await Promise.all(Array.from({ length: 60 }, () => l.check("burst")));
    expect(results.filter((r) => r.ok)).toHaveLength(10);
  });

  it("shares one connection however many limiters are created (no listener leak)", () => {
    const first = getRedis()!;
    for (let i = 0; i < 25; i++) createLimiter(name(), 5, 60_000);
    expect(getRedis()).toBe(first);
    expect(first.listenerCount("error")).toBeLessThanOrEqual(2);
  });

  it("namespaces limiters by name", async () => {
    const a = createLimiter(name(), 1, 60_000);
    const b = createLimiter(name(), 1, 60_000);
    expect((await a.check("k")).ok).toBe(true);
    expect((await b.check("k")).ok).toBe(true);
  });

  it("never stores the raw key (it may be an email or an address)", async () => {
    const l = createLimiter(name(), 5, 60_000);
    await l.check("203.0.113.9|person@example.com");
    const keys = await getRedis()!.keys("mf:rl:*");
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.join(" ")).not.toContain("person@example.com");
    expect(keys.join(" ")).not.toContain("203.0.113.9");
  });

  it("expires its keys, so idle callers leave nothing behind", async () => {
    const l = createLimiter(name(), 5, 1500);
    await l.check("k");
    const [key] = await getRedis()!.keys("mf:rl:*");
    const ttl = await getRedis()!.pttl(key!);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(1500);
  });

  it("falls back to a per-process limit, still enforced, when Redis is unreachable", async () => {
    process.env.REDIS_URL = "redis://127.0.0.1:6399/0"; // nothing listens here
    await closeRedis();
    const l = createLimiter(name(), 2, 60_000);
    expect((await l.check("k")).ok).toBe(true);
    expect((await l.check("k")).ok).toBe(true);
    expect((await l.check("k")).ok).toBe(false); // degraded, but not open
    await closeRedis();
  });
});
