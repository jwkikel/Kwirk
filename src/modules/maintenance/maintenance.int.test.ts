import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { emailVerificationTokens, passwordResetTokens, sessions, storedImages, users } from "@/db/schema";
import { POST } from "@/app/api/v1/internal/maintenance/route";
import { saveImage } from "@/modules/images/service";
import { getStorage } from "@/modules/images/storage";
import { runMaintenance } from "./service";

const png = (r = 100) => sharp({ create: { width: 30, height: 20, channels: 3, background: { r, g: 0, b: 0 } } }).png().toBuffer();
const DAY = 24 * 3600_000;
let uid = "";
let n = 0;

beforeAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images CASCADE`);
});
beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, stored_images CASCADE`);
  n += 1;
  [{ id: uid }] = (await db.insert(users).values({ email: `m${n}@example.com`, displayName: `maint_${n}`, passwordHash: "x" }).returning({ id: users.id })) as [{ id: string }];
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images CASCADE`);
});

const old = (ms: number) => new Date(Date.now() - ms);

describe("housekeeping", () => {
  it("removes expired sessions and keeps live ones", async () => {
    await db.insert(sessions).values([
      { id: "dead1", userId: uid, expiresAt: old(1000) },
      { id: "live1", userId: uid, expiresAt: new Date(Date.now() + DAY) },
    ]);
    const r = await runMaintenance();
    expect(r).toMatchObject({ skipped: false, expiredSessions: 1 });
    expect((await db.select().from(sessions)).map((s) => s.id)).toEqual(["live1"]);
  });

  it("removes spent and expired tokens a day later, but not fresh ones", async () => {
    await db.insert(passwordResetTokens).values([
      { id: "r-old-used", userId: uid, expiresAt: new Date(Date.now() + DAY), usedAt: old(2 * DAY) },
      { id: "r-old-expired", userId: uid, expiresAt: old(2 * DAY) },
      { id: "r-just-used", userId: uid, expiresAt: new Date(Date.now() + DAY), usedAt: old(1000) },
      { id: "r-live", userId: uid, expiresAt: new Date(Date.now() + DAY) },
    ]);
    await db.insert(emailVerificationTokens).values([
      { id: "v-old-used", userId: uid, email: "a@x.com", expiresAt: new Date(Date.now() + DAY), usedAt: old(2 * DAY) },
      { id: "v-old-expired", userId: uid, email: "a@x.com", expiresAt: old(2 * DAY) },
      { id: "v-live", userId: uid, email: "a@x.com", expiresAt: new Date(Date.now() + DAY) },
    ]);
    const r = await runMaintenance();
    expect(r.spentTokens).toBe(4);
    expect((await db.select().from(passwordResetTokens)).map((t) => t.id).sort()).toEqual(["r-just-used", "r-live"]);
    expect((await db.select().from(emailVerificationTokens)).map((t) => t.id)).toEqual(["v-live"]);
  });

  it("deletes orphaned uploads (row and file) but never anything still in use or recent", async () => {
    const orphan = await saveImage(uid, await png(10));
    const recent = await saveImage(uid, await png(20));
    await db.update(storedImages).set({ createdAt: old(2 * DAY) }).where(eq(storedImages.id, orphan.id));

    const r = await runMaintenance();
    expect(r.orphanImages).toBe(1);
    expect(await db.select().from(storedImages).where(eq(storedImages.id, orphan.id))).toHaveLength(0);
    expect(await getStorage().get(orphan.storageKey)).toBeNull();
    expect(await db.select().from(storedImages).where(eq(storedImages.id, recent.id))).toHaveLength(1); // under a day old
    expect(await getStorage().get(recent.storageKey)).not.toBeNull();
  });

  it("is a harmless no-op on a clean database, and repeatable", async () => {
    expect(await runMaintenance()).toEqual({ skipped: false, erasedLeftovers: 0, orphanImages: 0, expiredSessions: 0, spentTokens: 0 });
    expect(await runMaintenance()).toEqual({ skipped: false, erasedLeftovers: 0, orphanImages: 0, expiredSessions: 0, spentTokens: 0 });
  });

  it("skips (does nothing) while another run holds the lock, and works again once it's released", async () => {
    await db.insert(sessions).values({ id: "s-locked", userId: uid, expiresAt: old(1000) });
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('megaflair:maintenance'))`); // "another instance"
      expect(await runMaintenance()).toEqual({ skipped: true, erasedLeftovers: 0, orphanImages: 0, expiredSessions: 0, spentTokens: 0 });
      expect(await db.select().from(sessions)).toHaveLength(1); // untouched
    });
    expect(await runMaintenance()).toMatchObject({ skipped: false, expiredSessions: 1 });
  });

  it("several simultaneous runs together remove each row exactly once", async () => {
    await db.insert(sessions).values(Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, userId: uid, expiresAt: old(1000) })));
    const results = await Promise.all(Array.from({ length: 6 }, () => runMaintenance()));
    expect(results.some((r) => !r.skipped)).toBe(true);
    expect(results.reduce((sum, r) => sum + r.expiredSessions, 0)).toBe(20);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });
});

const call = (headers: Record<string, string> = {}) =>
  POST(new Request("http://x.test/api/v1/internal/maintenance", { method: "POST", headers }));
const SECRET = "a-long-random-secret-of-at-least-24-chars";

describe("the endpoint", () => {
  it("doesn't exist without a (sufficiently long) secret", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call({ authorization: "Bearer anything" })).status).toBe(404);
    vi.stubEnv("CRON_SECRET", "short");
    expect((await call({ authorization: "Bearer short" })).status).toBe(404);
  });

  it("refuses a missing, malformed, or wrong secret", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    for (const authorization of [undefined, "", "Bearer ", "Bearer wrong", `Basic ${SECRET}`, SECRET, `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(0, -1)}`]) {
      const res = await call(authorization === undefined ? {} : { authorization });
      expect(res.status, String(authorization)).toBe(401);
    }
  });

  it("runs with the right secret and reports what it did", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    await db.insert(sessions).values({ id: "dead", userId: uid, expiresAt: old(1000) });
    const res = await call({ authorization: `Bearer ${SECRET}` });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ skipped: false, expiredSessions: 1 });
  });
});
