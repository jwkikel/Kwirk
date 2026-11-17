import { describe, expect, it } from "vitest";
import { type Actor, HttpError, hasRole, requireOwner, requireRole } from "./authz";

const actor = (role: Actor["role"], suspended = false, emailVerified = role !== "guest"): Actor => ({
  id: role === "guest" ? null : "u1",
  role,
  suspended,
  emailVerified,
});

describe("hasRole", () => {
  it("respects the hierarchy", () => {
    expect(hasRole("admin", "moderator")).toBe(true);
    expect(hasRole("moderator", "user")).toBe(true);
    expect(hasRole("user", "moderator")).toBe(false);
    expect(hasRole("guest", "user")).toBe(false);
  });
});

describe("requireRole", () => {
  it("returns 401 for guests and 403 for insufficient role", () => {
    expect(() => requireRole(actor("guest"), "user")).toThrowError(
      expect.objectContaining({ status: 401 }),
    );
    expect(() => requireRole(actor("user"), "moderator")).toThrowError(
      expect.objectContaining({ status: 403 }),
    );
  });

  it("blocks suspended users on writes only", () => {
    expect(() => requireRole(actor("user", true), "user")).not.toThrow();
    expect(() => requireRole(actor("user", true), "user", { write: true })).toThrowError(
      expect.objectContaining({ code: "account_suspended" }),
    );
  });
});

describe("requireRole with verified email", () => {
  it("only applies when asked for, and says why when it blocks", () => {
    const unverified = actor("user", false, false);
    expect(() => requireRole(unverified, "user")).not.toThrow();
    expect(() => requireRole(unverified, "user", { verified: false })).not.toThrow();
    expect(() => requireRole(unverified, "user", { verified: true })).toThrowError(
      expect.objectContaining({ status: 403, code: "email_unverified" }),
    );
    expect(() => requireRole(actor("user"), "user", { verified: true })).not.toThrow();
  });

  it("checks sign-in and role before verification, and applies to staff too", () => {
    expect(() => requireRole(actor("guest"), "user", { verified: true })).toThrowError(expect.objectContaining({ status: 401 }));
    expect(() => requireRole(actor("user", false, false), "moderator", { verified: true })).toThrowError(expect.objectContaining({ code: "forbidden" }));
    expect(() => requireRole(actor("moderator", false, false), "user", { verified: true })).toThrowError(expect.objectContaining({ code: "email_unverified" }));
  });

  it("reports a suspension ahead of an unverified address", () => {
    expect(() => requireRole(actor("user", true, false), "user", { write: true, verified: true })).toThrowError(
      expect.objectContaining({ code: "account_suspended" }),
    );
  });
});

describe("requireOwner", () => {
  it("hides existence from non-owners with 404", () => {
    expect(() => requireOwner(actor("user"), "someone-else")).toThrowError(HttpError);
    expect(() => requireOwner(actor("user"), "u1")).not.toThrow();
  });
});
