import { describe, expect, it } from "vitest";
import { logQuerySchema, queueQuerySchema, reasonBodySchema } from "./validation";

describe("reason body", () => {
  it("trims and accepts ordinary text", () => {
    expect(reasonBodySchema.parse({ reason: "  Off topic  " })).toEqual({ reason: "Off topic" });
  });

  it.each([
    ["missing", {}],
    ["empty", { reason: "" }],
    ["whitespace only", { reason: "   \n " }],
    ["not a string", { reason: 5 }],
    ["too long", { reason: "x".repeat(501) }],
    ["NUL byte (Postgres cannot store it)", { reason: "bad\u0000reason" }],
  ])("rejects %s", (_name, body) => {
    expect(reasonBodySchema.safeParse(body).success).toBe(false);
  });

  it("accepts exactly the maximum length", () => {
    expect(reasonBodySchema.safeParse({ reason: "x".repeat(500) }).success).toBe(true);
  });
});

describe("queue and log queries", () => {
  it("defaults to the pending queue", () => {
    expect(queueQuerySchema.parse({})).toEqual({ status: "pending", limit: 25, offset: 0 });
  });

  it("rejects unknown statuses and out-of-range paging", () => {
    expect(queueQuerySchema.safeParse({ status: "deleted" }).success).toBe(false);
    expect(queueQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(queueQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(queueQuerySchema.safeParse({ offset: "-1" }).success).toBe(false);
  });

  it("only filters the log by moderation decisions", () => {
    expect(logQuerySchema.parse({ action: "reject" }).action).toBe("reject");
    expect(logQuerySchema.safeParse({ action: "suspend" }).success).toBe(false);
  });
});
