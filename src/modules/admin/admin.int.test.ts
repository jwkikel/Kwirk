import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { assets, moderationActions, suspensions, users } from "@/db/schema";
import { BUILTIN_EFFECTS, BUILTIN_STAMPS } from "@/editor/builtin-assets";
import { deleteAccount } from "@/modules/auth/service";
import { hashPassword } from "@/modules/auth/password";
import { isSuspended } from "@/modules/auth/sessions";
import { listLog } from "@/modules/moderation/service";
import { listAudit } from "./audit";
import { ensureBuiltinAssets, listActiveAssets, listAllAssets, updateAsset } from "./assets";
import { getUserDetail, liftSuspension, listUsers, setRole, suspendUser } from "./users";

const reject = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { status?: number; code?: string });
const PASSWORD = "correct-horse-battery";

let n = 0;
let HASH = "";
async function makeUser(role: "user" | "moderator" | "admin" = "user", over: Partial<{ displayName: string; email: string }> = {}) {
  n += 1;
  const [u] = await db
    .insert(users)
    .values({
      email: over.email ?? `adm${n}@example.com`,
      displayName: over.displayName ?? `admin_test_${n}`,
      passwordHash: HASH, // hashed once: argon2 is deliberately slow
      role,
    })
    .returning({ id: users.id, displayName: users.displayName, email: users.email });
  return u!;
}

const roleOf = async (id: string) => (await db.select({ r: users.role }).from(users).where(eq(users.id, id)))[0]!.r;
const audit = (targetId: string) => db.select().from(moderationActions).where(eq(moderationActions.targetId, targetId));
const adminCount = async () => (await db.select().from(users).where(and(eq(users.role, "admin"), sql`deleted_at is null`))).length;

beforeAll(async () => {
  HASH = await hashPassword(PASSWORD);
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});
beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});
afterAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});

describe("changing roles", () => {
  it("changes the role, takes effect immediately, and writes one audit row with before and after", async () => {
    const admin = await makeUser("admin");
    const u = await makeUser();

    const detail = await setRole(admin.id, u.id, "moderator", "Trusted helper");
    expect(detail.role).toBe("moderator");
    expect(await roleOf(u.id)).toBe("moderator");
    const rows = await audit(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: admin.id, action: "role_change", targetType: "user", reason: "Trusted helper" });
    expect(rows[0]!.beforeAfter).toEqual({ role: { from: "user", to: "moderator" } });
  });

  it("records nothing when the role is already what was asked", async () => {
    const admin = await makeUser("admin");
    const u = await makeUser("moderator");
    await setRole(admin.id, u.id, "moderator", null);
    expect(await audit(u.id)).toHaveLength(0);
  });

  it("won't let you change your own role", async () => {
    const admin = await makeUser("admin");
    await makeUser("admin");
    expect(await reject(setRole(admin.id, admin.id, "user", null))).toMatchObject({ status: 403, code: "self_change" });
    expect(await roleOf(admin.id)).toBe("admin");
    expect(await audit(admin.id)).toHaveLength(0);
  });

  it("refuses unknown and deleted users", async () => {
    const admin = await makeUser("admin");
    const gone = await makeUser();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, gone.id));
    expect(await reject(setRole(admin.id, "00000000-0000-4000-8000-000000000001", "user", null))).toMatchObject({ status: 404 });
    expect(await reject(setRole(admin.id, gone.id, "admin", null))).toMatchObject({ status: 409, code: "user_deleted" });
    expect(await roleOf(gone.id)).toBe("user");
  });

  it("never demotes the last admin, but can once another exists", async () => {
    const a = await makeUser("admin");
    const b = await makeUser("admin");
    await db.update(users).set({ role: "moderator" }).where(eq(users.id, b.id)); // only a remains
    const c = await makeUser("moderator");
    // a is the only admin; someone else (not a) trying to demote them is blocked.
    expect(await reject(setRole(c.id, a.id, "user", null))).toMatchObject({ status: 409, code: "last_admin" });
    expect(await roleOf(a.id)).toBe("admin");
    expect(await audit(a.id)).toHaveLength(0);

    await setRole(a.id, b.id, "admin", null);
    expect((await setRole(b.id, a.id, "user", null)).role).toBe("user"); // fine: b is still an admin
    expect(await adminCount()).toBe(1);
  });

  it("two admins demoting each other at once leave exactly one admin", async () => {
    // Many rounds: the race only shows up when the two requests interleave closely.
    for (let round = 0; round < 40; round++) {
      await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
      const a = await makeUser("admin");
      const b = await makeUser("admin");
      const results = await Promise.allSettled([setRole(a.id, b.id, "user", null), setRole(b.id, a.id, "user", null)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await adminCount()).toBe(1);
    }
  });

  it("deleting an account and demoting the other admin at once still leaves one admin", async () => {
    for (let round = 0; round < 40; round++) {
      await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
      const a = await makeUser("admin");
      const b = await makeUser("admin");
      await Promise.allSettled([deleteAccount(a.id, PASSWORD), setRole(a.id, b.id, "user", null)]);
      expect(await adminCount()).toBe(1);
    }
  });
});

describe("suspending", () => {
  it("suspends, which the session check sees, and audits it", async () => {
    const admin = await makeUser("admin");
    const u = await makeUser();
    expect(await isSuspended(u.id)).toBe(false);

    const detail = await suspendUser(admin.id, u.id, { reason: "Spamming", endsAt: null });
    expect(detail.suspended).toBe(true);
    expect(detail.suspensions[0]).toMatchObject({ reason: "Spamming", active: true, endsAt: null, imposedBy: admin.displayName });
    expect(await isSuspended(u.id)).toBe(true);
    const rows = await audit(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "suspend", actorId: admin.id, reason: "Spamming" });
  });

  it("refuses self-suspension, unknown or deleted users, and absurdly long terms", async () => {
    const admin = await makeUser("admin");
    const gone = await makeUser();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, gone.id));
    const u = await makeUser();
    expect(await reject(suspendUser(admin.id, admin.id, { reason: "x", endsAt: null }))).toMatchObject({ status: 403, code: "self_change" });
    expect(await reject(suspendUser(admin.id, "00000000-0000-4000-8000-000000000002", { reason: "x", endsAt: null }))).toMatchObject({ status: 404 });
    expect(await reject(suspendUser(admin.id, gone.id, { reason: "x", endsAt: null }))).toMatchObject({ status: 409, code: "user_deleted" });
    const tooLong = new Date(Date.now() + 6 * 365 * 24 * 3600 * 1000);
    expect(await reject(suspendUser(admin.id, u.id, { reason: "x", endsAt: tooLong }))).toMatchObject({ status: 422 });
    expect(await db.select().from(suspensions)).toHaveLength(0);
  });

  it("allows only one active suspension at a time, even when requests race", async () => {
    const admin = await makeUser("admin");
    const u = await makeUser();
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => suspendUser(admin.id, u.id, { reason: "x", endsAt: null })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ status: 409, code: "already_suspended" });
    expect(await db.select().from(suspensions).where(eq(suspensions.userId, u.id))).toHaveLength(1);
    expect(await audit(u.id)).toHaveLength(1);
  });

  it("lets a new suspension start after the previous one has expired", async () => {
    const admin = await makeUser("admin");
    const u = await makeUser();
    await db.insert(suspensions).values({
      userId: u.id,
      imposedBy: admin.id,
      reason: "old",
      startsAt: new Date(Date.now() - 2 * 3600_000),
      endsAt: new Date(Date.now() - 3600_000),
    });
    expect(await isSuspended(u.id)).toBe(false);
    const detail = await suspendUser(admin.id, u.id, { reason: "again", endsAt: new Date(Date.now() + 3600_000) });
    expect(detail.suspensions.filter((s) => s.active)).toHaveLength(1);
    expect(detail.suspensions).toHaveLength(2); // history is kept
  });

  it("lifts a suspension by ending it (history stays), audits it once, and refuses a repeat", async () => {
    const admin = await makeUser("admin");
    const u = await makeUser();
    const other = await makeUser();
    const detail = await suspendUser(admin.id, u.id, { reason: "x", endsAt: null });
    const sid = detail.suspensions[0]!.id;

    expect(await reject(liftSuspension(admin.id, other.id, sid))).toMatchObject({ status: 404 }); // wrong user
    const lifted = await liftSuspension(admin.id, u.id, sid);
    expect(lifted.suspended).toBe(false);
    expect(lifted.suspensions).toHaveLength(1);
    expect(lifted.suspensions[0]!.endsAt).toBeInstanceOf(Date);
    expect(await isSuspended(u.id)).toBe(false);

    expect(await reject(liftSuspension(admin.id, u.id, sid))).toMatchObject({ status: 409, code: "not_active" });
    expect(await reject(liftSuspension(admin.id, u.id, "00000000-0000-4000-8000-000000000003"))).toMatchObject({ status: 404 });
    expect((await audit(u.id)).map((a) => a.action).sort()).toEqual(["lift_suspension", "suspend"]);
  });

  it("racing lifts record a single entry", async () => {
    const admin = await makeUser("admin");
    const u = await makeUser();
    const sid = (await suspendUser(admin.id, u.id, { reason: "x", endsAt: null })).suspensions[0]!.id;
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => liftSuspension(admin.id, u.id, sid)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await audit(u.id)).filter((a) => a.action === "lift_suspension")).toHaveLength(1);
  });
});

describe("finding users", () => {
  it("searches email and display name case-insensitively, and treats wildcards literally", async () => {
    await makeUser("user", { displayName: "Alice_Wonder", email: "alice@example.com" });
    await makeUser("user", { displayName: "bob", email: "robert@example.com" });
    await makeUser("moderator", { displayName: "100%sure", email: "pct@example.com" });

    expect((await listUsers({ q: "ALICE" })).items.map((u) => u.displayName)).toEqual(["Alice_Wonder"]);
    expect((await listUsers({ q: "robert@" })).items.map((u) => u.displayName)).toEqual(["bob"]);
    expect((await listUsers({ q: "%" })).items.map((u) => u.displayName)).toEqual(["100%sure"]); // not "everything"
    expect((await listUsers({ q: "_" })).items.map((u) => u.displayName)).toEqual(["Alice_Wonder"]);
    expect((await listUsers({ q: "\\" })).items).toHaveLength(0);
    expect((await listUsers({ role: "moderator" })).items.map((u) => u.displayName)).toEqual(["100%sure"]);
    expect((await listUsers({})).total).toBe(3);
  });

  it("hides deleted accounts unless asked, and flags suspended ones", async () => {
    const admin = await makeUser("admin");
    const gone = await makeUser();
    const bad = await makeUser();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, gone.id));
    await suspendUser(admin.id, bad.id, { reason: "x", endsAt: null });

    const active = await listUsers({});
    expect(active.items.map((u) => u.id)).not.toContain(gone.id);
    expect(active.items.find((u) => u.id === bad.id)).toMatchObject({ suspended: true, deleted: false });
    expect(active.items.find((u) => u.id === admin.id)).toMatchObject({ suspended: false });
    const all = await listUsers({ includeDeleted: true });
    expect(all.items.find((u) => u.id === gone.id)).toMatchObject({ deleted: true });
  });

  it("shows a user's activity counts and suspension history", async () => {
    const admin = await makeUser("admin");
    const u = await makeUser();
    const detail = await getUserDetail(u.id);
    expect(detail.activity).toEqual({
      projects: 0,
      submissions: { total: 0, approved: 0, rejected: 0, pending: 0 },
      comments: 0,
      likesGiven: 0,
      reportsFiled: 0,
    });
    expect(detail.email).toBe(u.email);
    expect(await reject(getUserDetail("00000000-0000-4000-8000-000000000004"))).toMatchObject({ status: 404 });
    expect(admin.id).toBeTruthy();
  });
});

describe("audit log", () => {
  it("lists admin and moderation actions with filters, and labels user targets", async () => {
    const admin = await makeUser("admin");
    const other = await makeUser("admin");
    const u = await makeUser();
    await setRole(admin.id, u.id, "moderator", null);
    const s = await suspendUser(other.id, u.id, { reason: "spam", endsAt: null });
    await liftSuspension(other.id, u.id, s.suspensions[0]!.id);

    const all = await listAudit();
    expect(all.total).toBe(3);
    expect(all.items.map((i) => i.action)).toEqual(["lift_suspension", "suspend", "role_change"]); // newest first
    expect(all.items[0]).toMatchObject({ targetLabel: u.displayName, actor: { id: other.id, displayName: other.displayName } });

    expect((await listAudit({ actor: admin.id })).items.map((i) => i.action)).toEqual(["role_change"]);
    expect((await listAudit({ action: "suspend" })).items).toHaveLength(1);
    expect((await listAudit({ target: u.id })).total).toBe(3);
    expect((await listAudit({ target: admin.id })).total).toBe(0);
  });

  it("keeps role changes and suspensions out of the moderators' log", async () => {
    const admin = await makeUser("admin");
    const u = await makeUser();
    await setRole(admin.id, u.id, "moderator", "secret admin business");
    await suspendUser(admin.id, u.id, { reason: "also admin business", endsAt: null });
    await updateAsset(admin.id, (await listAllAssets())[0]!.id, { active: false });

    expect((await listAudit()).total).toBe(3);
    const modLog = await listLog();
    expect(modLog.total).toBe(0);
    expect(modLog.items).toEqual([]);
  });
});

describe("asset catalogue", () => {
  it("mirrors the built-ins with their fixed ids, idempotently, and keeps admin edits", async () => {
    await ensureBuiltinAssets();
    await ensureBuiltinAssets();
    const all = await listAllAssets();
    expect(all).toHaveLength(BUILTIN_STAMPS.length + BUILTIN_EFFECTS.length);
    expect(all.every((a) => a.builtin && a.active)).toBe(true);
    expect(all.map((a) => a.id)).toEqual(expect.arrayContaining([BUILTIN_STAMPS[0]!.id, BUILTIN_EFFECTS[0]!.id]));

    const admin = await makeUser("admin");
    await updateAsset(admin.id, BUILTIN_STAMPS[0]!.id, { name: "Gold star", active: false });
    await ensureBuiltinAssets(); // must not undo it
    const star = (await listAllAssets()).find((a) => a.id === BUILTIN_STAMPS[0]!.id)!;
    expect(star).toMatchObject({ name: "Gold star", active: false });
  });

  it("serves only active assets publicly, filtered by kind", async () => {
    const admin = await makeUser("admin");
    await ensureBuiltinAssets();
    await updateAsset(admin.id, BUILTIN_STAMPS[1]!.id, { active: false });
    const active = await listActiveAssets();
    expect(active.map((a) => a.id)).not.toContain(BUILTIN_STAMPS[1]!.id);
    expect(active).toHaveLength(BUILTIN_STAMPS.length + BUILTIN_EFFECTS.length - 1);
    expect((await listActiveAssets({ kind: "effect" })).every((a) => a.kind === "effect")).toBe(true);
    expect((await listActiveAssets({ kind: "frame" }))).toEqual([]);
    expect((await listActiveAssets({ category: "filters" })).length).toBe(BUILTIN_EFFECTS.length); // case-insensitive
    // No internal fields leak.
    expect(Object.keys(active[0]!).sort()).toEqual(["category", "id", "kind", "name"]);
  });

  it("audits each change with before and after, and nothing when nothing changed", async () => {
    const admin = await makeUser("admin");
    await ensureBuiltinAssets();
    const id = BUILTIN_STAMPS[2]!.id;
    const before = (await listAllAssets()).find((a) => a.id === id)!;

    await updateAsset(admin.id, id, { name: before.name, active: true }); // same values
    expect(await audit(id)).toHaveLength(0);

    await updateAsset(admin.id, id, { category: "Hot", active: false });
    const rows = await audit(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "asset_update", targetType: "asset", actorId: admin.id });
    expect(rows[0]!.beforeAfter).toEqual({
      category: { from: "Emoji", to: "Hot" },
      active: { from: true, to: false },
    });
  });

  it("refuses duplicate names within a kind, unknown ids, and invalid values", async () => {
    const admin = await makeUser("admin");
    await ensureBuiltinAssets();
    expect(await reject(updateAsset(admin.id, BUILTIN_STAMPS[0]!.id, { name: BUILTIN_STAMPS[1]!.name.toUpperCase() }))).toMatchObject({ status: 409, code: "name_taken" });
    expect(await reject(updateAsset(admin.id, "00000000-0000-4000-8000-000000000005", { active: false }))).toMatchObject({ status: 404 });
    await expect(db.update(assets).set({ name: "" }).where(eq(assets.id, BUILTIN_STAMPS[0]!.id))).rejects.toThrow();
    await expect(db.update(assets).set({ name: "x".repeat(41) }).where(eq(assets.id, BUILTIN_STAMPS[0]!.id))).rejects.toThrow();
    expect((await listAllAssets()).find((a) => a.id === BUILTIN_STAMPS[0]!.id)!.name).toBe(BUILTIN_STAMPS[0]!.name);
  });
});
