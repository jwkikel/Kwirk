import { describe, expect, it } from "vitest";
import { BUILTIN_EFFECTS, BUILTIN_STAMPS, visibleAssets } from "@/editor/builtin-assets";
import { assetPatchSchema, auditQuerySchema, roleBodySchema, suspendBodySchema, userQuerySchema } from "./validation";

describe("role body", () => {
  it("accepts the three roles and an optional reason", () => {
    expect(roleBodySchema.parse({ role: "moderator" })).toEqual({ role: "moderator", reason: null });
    expect(roleBodySchema.parse({ role: "admin", reason: " ok " })).toEqual({ role: "admin", reason: "ok" });
  });
  it.each([{}, { role: "owner" }, { role: "guest" }, { role: "user", reason: "x".repeat(501) }, { role: "user", reason: "a\u0000" }])("rejects %j", (b) => {
    expect(roleBodySchema.safeParse(b).success).toBe(false);
  });
});

describe("suspension body", () => {
  const future = (ms: number) => new Date(Date.now() + ms).toISOString();

  it("needs a reason; an end is optional", () => {
    expect(suspendBodySchema.parse({ reason: "spam" })).toEqual({ reason: "spam", endsAt: null });
    expect(suspendBodySchema.parse({ reason: "spam", endsAt: null }).endsAt).toBeNull();
    const withEnd = suspendBodySchema.parse({ reason: "spam", endsAt: future(3600_000) });
    expect(withEnd.endsAt).toBeInstanceOf(Date);
    expect(suspendBodySchema.safeParse({ reason: "  " }).success).toBe(false);
    expect(suspendBodySchema.safeParse({}).success).toBe(false);
  });

  it.each([
    ["in the past", () => new Date(Date.now() - 1000).toISOString()],
    ["not a date", () => "tomorrow"],
    ["no time zone", () => "2099-01-01T00:00:00"],
    ["over five years", () => future(6 * 365 * 86400_000)],
  ])("rejects an end that is %s", (_n, make) => {
    expect(suspendBodySchema.safeParse({ reason: "x", endsAt: make() }).success).toBe(false);
  });
});

describe("queries", () => {
  it("bounds paging and filters", () => {
    expect(userQuerySchema.parse({})).toEqual({ limit: 25, offset: 0 });
    expect(userQuerySchema.parse({ includeDeleted: "true", role: "admin", q: "  bob " })).toMatchObject({ includeDeleted: true, role: "admin", q: "bob" });
    for (const bad of [{ limit: "0" }, { limit: "101" }, { offset: "-1" }, { role: "root" }, { includeDeleted: "yes" }, { q: "x".repeat(101) }]) {
      expect(userQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("audit filters need real ids and known actions", () => {
    const id = "123e4567-e89b-42d3-a456-426614174000";
    expect(auditQuerySchema.parse({ actor: id, target: id, action: "suspend" })).toMatchObject({ actor: id, target: id });
    for (const bad of [{ actor: "nope" }, { target: "1" }, { action: "ban" }]) {
      expect(auditQuerySchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("asset patch", () => {
  it("needs at least one change and trims text", () => {
    expect(assetPatchSchema.parse({ name: " Gold star " })).toEqual({ name: "Gold star" });
    expect(assetPatchSchema.parse({ active: false })).toEqual({ active: false });
    for (const bad of [{}, { name: "" }, { name: "x".repeat(41) }, { category: " " }, { category: "x".repeat(31) }, { active: "no" }, { name: "a\u0000" }]) {
      expect(assetPatchSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("palette visibility", () => {
  const all = BUILTIN_STAMPS;
  const star = all[0]!;

  it("offers everything when there is no usable list (offline, error, empty catalogue)", () => {
    expect(visibleAssets(all, null)).toHaveLength(all.length);
    expect(visibleAssets(all, new Set())).toHaveLength(all.length);
  });

  it("hides retired assets, but keeps one that is in use", () => {
    const active = new Set(all.slice(1).map((a) => a.id)); // the star is retired
    expect(visibleAssets(all, active).map((a) => a.id)).not.toContain(star.id);
    expect(visibleAssets(all, active)).toHaveLength(all.length - 1);
    expect(visibleAssets(all, active, new Set([star.id])).map((a) => a.id)).toContain(star.id);
  });

  it("works for effects too, and ignores catalogue entries the editor doesn't know", () => {
    const active = new Set([BUILTIN_EFFECTS[0]!.id, "00000000-0000-4000-8000-0000000000ff"]);
    expect(visibleAssets(BUILTIN_EFFECTS, active).map((e) => e.id)).toEqual([BUILTIN_EFFECTS[0]!.id]);
  });
});
