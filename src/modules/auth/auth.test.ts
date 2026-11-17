import { describe, expect, it } from "vitest";
import { isSameOriginRequest } from "@/lib/csrf";
import { RateLimiter } from "@/lib/rate-limit";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "./password";
import { hashToken, looksLikeToken, newToken } from "./tokens";
import {
  PASSWORD_MAX,
  changePasswordSchema,
  displayNameSchema,
  loginSchema,
  newPasswordSchema,
  patchMeSchema,
  registerSchema,
  safeNext,
} from "./validation";

describe("password hashing", () => {
  it("round-trips and uses argon2id with a per-hash salt", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).toMatch(/^\$argon2id\$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword(a, "correct horse battery")).toBe(true);
    expect(await verifyPassword(a, "wrong password")).toBe(false);
  });

  it("treats malformed or placeholder hashes as a mismatch rather than throwing", async () => {
    expect(await verifyPassword("!", "anything")).toBe(false);
    expect(await verifyPassword("not-a-hash", "anything")).toBe(false);
    await expect(verifyAgainstDummy("x")).resolves.toBeUndefined();
  });
});

describe("tokens", () => {
  it("are 43-char url-safe strings and unique", () => {
    const a = newToken();
    expect(looksLikeToken(a)).toBe(true);
    expect(a).toHaveLength(43);
    expect(newToken()).not.toBe(a);
  });

  it("hash deterministically and never equal the raw token", () => {
    const t = newToken();
    expect(hashToken(t)).toBe(hashToken(t));
    expect(hashToken(t)).not.toBe(t);
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reject malformed tokens before any database lookup", () => {
    for (const bad of ["", "short", "x".repeat(44), "../etc/passwd", `${"a".repeat(42)}!`]) {
      expect(looksLikeToken(bad)).toBe(false);
    }
  });
});

describe("validation", () => {
  it("normalises email and rejects bad ones", () => {
    const ok = registerSchema.parse({ email: "  Me@Example.COM ", displayName: "alice", password: "longenough1" });
    expect(ok.email).toBe("me@example.com");
    expect(registerSchema.safeParse({ email: "nope", displayName: "alice", password: "longenough1" }).success).toBe(false);
  });

  it("enforces display name rules, including reserved names and case", () => {
    expect(displayNameSchema.safeParse("ab").success).toBe(false);
    expect(displayNameSchema.safeParse("has space").success).toBe(false);
    expect(displayNameSchema.safeParse("<script>").success).toBe(false);
    expect(displayNameSchema.safeParse("a".repeat(31)).success).toBe(false);
    expect(displayNameSchema.safeParse("Admin").success).toBe(false);
    expect(displayNameSchema.safeParse("MODERATOR").success).toBe(false);
    expect(displayNameSchema.safeParse("deleted-1234abcd").success).toBe(false);
    expect(displayNameSchema.safeParse("cool_user-1").success).toBe(true);
  });

  it("enforces password length bounds and nothing else", () => {
    expect(newPasswordSchema.safeParse("short").success).toBe(false);
    expect(newPasswordSchema.safeParse("aaaaaaaaaa").success).toBe(true); // length over composition
    expect(newPasswordSchema.safeParse("a".repeat(PASSWORD_MAX + 1)).success).toBe(false);
  });

  it("does not rule-check existing passwords at login, only bounds them", () => {
    expect(loginSchema.safeParse({ email: "a@b.co", password: "x" }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "a@b.co", password: "" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "a@b.co", password: "x".repeat(PASSWORD_MAX + 1) }).success).toBe(false);
  });

  it("requires something to update, and applies new-password rules on change", () => {
    expect(patchMeSchema.safeParse({}).success).toBe(false);
    expect(patchMeSchema.safeParse({ displayName: "newname" }).success).toBe(true);
    expect(changePasswordSchema.safeParse({ currentPassword: "old", newPassword: "short" }).success).toBe(false);
  });
});

describe("safeNext (open-redirect protection)", () => {
  it("allows same-site relative paths", () => {
    expect(safeNext("/editor")).toBe("/editor");
    expect(safeNext("/me/settings?tab=1")).toBe("/me/settings?tab=1");
  });

  it("rejects everything that could leave the site", () => {
    for (const bad of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "javascript:alert(1)",
      "evil",
      "/ok\nSet-Cookie: x=1",
      "/with\\backslash",
      "/" + "a".repeat(600),
      "",
    ]) {
      expect(safeNext(bad)).toBe("/");
    }
    expect(safeNext(null)).toBe("/");
    expect(safeNext(undefined, "/home")).toBe("/home");
  });
});

describe("isSameOriginRequest", () => {
  const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });

  it("always allows safe methods", () => {
    expect(isSameOriginRequest(h({ "sec-fetch-site": "cross-site" }), "GET")).toBe(true);
  });

  it("trusts Sec-Fetch-Site for unsafe methods", () => {
    expect(isSameOriginRequest(h({ "sec-fetch-site": "same-origin" }), "POST")).toBe(true);
    expect(isSameOriginRequest(h({ "sec-fetch-site": "none" }), "POST")).toBe(true);
    expect(isSameOriginRequest(h({ "sec-fetch-site": "cross-site" }), "POST")).toBe(false);
    expect(isSameOriginRequest(h({ "sec-fetch-site": "same-site" }), "DELETE")).toBe(false);
  });

  it("falls back to comparing Origin with Host", () => {
    expect(isSameOriginRequest(h({ origin: "http://localhost:3000", host: "localhost:3000" }), "POST")).toBe(true);
    expect(isSameOriginRequest(h({ origin: "https://evil.example", host: "localhost:3000" }), "POST")).toBe(false);
    expect(isSameOriginRequest(h({ origin: "garbage", host: "localhost:3000" }), "POST")).toBe(false);
  });

  it("allows non-browser clients that send neither header", () => {
    expect(isSameOriginRequest(h({}), "POST")).toBe(true);
  });
});

describe("RateLimiter", () => {
  it("allows up to max attempts per window, then blocks with a retry hint", () => {
    let t = 0;
    const rl = new RateLimiter(3, 1000, () => t);
    expect(rl.check("k").ok).toBe(true);
    expect(rl.check("k").ok).toBe(true);
    expect(rl.check("k").ok).toBe(true);
    const blocked = rl.check("k");
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSec).toBe(1);
  });

  it("recovers as old attempts leave the window", () => {
    let t = 0;
    const rl = new RateLimiter(2, 1000, () => t);
    rl.check("k");
    t = 400;
    rl.check("k");
    expect(rl.check("k").ok).toBe(false);
    t = 1001; // first attempt expired, second has not
    expect(rl.check("k").ok).toBe(true);
    expect(rl.check("k").ok).toBe(false);
  });

  it("tracks keys independently and supports reset", () => {
    const rl = new RateLimiter(1, 1000, () => 0);
    expect(rl.check("a").ok).toBe(true);
    expect(rl.check("b").ok).toBe(true);
    expect(rl.check("a").ok).toBe(false);
    rl.reset("a");
    expect(rl.check("a").ok).toBe(true);
  });

  it("does not count blocked attempts against the window", () => {
    let t = 0;
    const rl = new RateLimiter(1, 1000, () => t);
    rl.check("k");
    for (let i = 0; i < 50; i++) rl.check("k"); // hammering while blocked
    t = 1001;
    expect(rl.check("k").ok).toBe(true); // not extended by the blocked attempts
  });
});
