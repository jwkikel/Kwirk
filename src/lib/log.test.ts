import { afterEach, describe, expect, it, vi } from "vitest";
import { describeError, logError, logEvent, pathOnly } from "./log";

afterEach(() => vi.restoreAllMocks());

describe("describeError", () => {
  it("keeps the first line of the message only, so appended query parameters never reach the log", () => {
    // Shaped like a drizzle failure: the SQL is the first line; the bound values follow.
    const e = new Error('Failed query: insert into "users" ("email") values ($1)\nparams: alice@example.com,$argon2id$secret-hash');
    const d = describeError(e);
    expect(d.message).toBe('Failed query: insert into "users" ("email") values ($1)');
    expect(JSON.stringify(d)).not.toContain("alice@example.com");
    expect(JSON.stringify(d)).not.toContain("argon2id");
  });

  it("does not put the message into the stack, even though stacks begin with it", () => {
    const e = new Error("line one\nsecret-token-123");
    const d = describeError(e);
    expect(d.stack?.every((l) => l.startsWith("at "))).toBe(true);
    expect(JSON.stringify(d)).not.toContain("secret-token-123");
  });

  it("truncates long messages", () => {
    expect(describeError(new Error("x".repeat(5000))).message).toHaveLength(300);
  });

  it("surfaces a database or system code from the error or its cause", () => {
    const pg = Object.assign(new Error("duplicate key"), { code: "23505" });
    expect(describeError(new Error("Failed query", { cause: pg })).code).toBe("23505");
    expect(describeError(Object.assign(new Error("connect"), { code: "ECONNREFUSED" })).code).toBe("ECONNREFUSED");
    expect(describeError(new Error("plain")).code).toBeUndefined();
  });

  it("can leave the message out, for errors that quote personal data (an SMTP rejection naming the recipient)", () => {
    const smtp = Object.assign(new Error("550 5.1.1 <alice@example.com>: Recipient address rejected"), { code: "EENVELOPE", responseCode: 550 });
    const d = describeError(smtp, { omitMessage: true });
    expect(d).toMatchObject({ name: "Error", message: "", code: "EENVELOPE", responseCode: 550 });
    expect(JSON.stringify(d)).not.toContain("alice@example.com");
    // Without the option the first line is kept, as for any other error.
    expect(describeError(smtp).message).toContain("Recipient address rejected");
  });

  it("copes with things that are not Error objects", () => {
    expect(describeError("just a string\nsecond line")).toMatchObject({ name: "string", message: "just a string" });
    expect(describeError(undefined).message).toBe("");
    expect(describeError({ weird: true }).name).toBe("object");
  });
});

describe("pathOnly", () => {
  it("drops the query string and fragment (reset and verification links carry tokens there)", () => {
    expect(pathOnly("/verify-email?token=abc123")).toBe("/verify-email");
    expect(pathOnly("/reset-password?token=abc#x")).toBe("/reset-password");
    expect(pathOnly("/gallery/1")).toBe("/gallery/1");
  });
});

describe("logEvent / logError", () => {
  it("writes one JSON object per line, on the stream that matches the level", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
    logEvent("info", "started", { port: 3000 });
    logEvent("warn", "slow", { ms: 900 });
    logError("api_error", new Error("boom"), { method: "POST", path: "/api/v1/x" });

    expect(info).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(err.mock.calls[0]![0]));
    expect(line).toMatchObject({ level: "error", event: "api_error", method: "POST", path: "/api/v1/x", error: { name: "Error", message: "boom" } });
    expect(new Date(line.time).toString()).not.toBe("Invalid Date");
    expect(JSON.parse(String(info.mock.calls[0]![0]))).toMatchObject({ level: "info", event: "started", port: 3000 });
  });
});
