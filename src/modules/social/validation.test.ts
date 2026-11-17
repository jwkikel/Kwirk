import { describe, expect, it } from "vitest";
import { actionReportSchema, optionalReasonSchema, reportQueueQuerySchema } from "@/modules/moderation/validation";
import { commentBodySchema, commentListQuerySchema, reportBodySchema } from "./validation";

describe("comment body", () => {
  it("trims and keeps text exactly as written (no HTML handling here: it is escaped on output)", () => {
    expect(commentBodySchema.parse({ body: "  <b>hi</b> & bye  " })).toEqual({ body: "<b>hi</b> & bye" });
  });

  it.each([
    ["missing", {}],
    ["empty", { body: "" }],
    ["whitespace", { body: " \n\t " }],
    ["number", { body: 5 }],
    ["too long", { body: "x".repeat(1001) }],
    ["NUL byte", { body: "a\u0000b" }],
  ])("rejects %s", (_n, input) => {
    expect(commentBodySchema.safeParse(input).success).toBe(false);
  });

  it("accepts exactly 1000 characters", () => {
    expect(commentBodySchema.safeParse({ body: "x".repeat(1000) }).success).toBe(true);
  });
});

describe("report body", () => {
  it("requires a known category, and defaults the note", () => {
    expect(reportBodySchema.parse({ category: "spam" })).toEqual({ category: "spam", note: "" });
    expect(reportBodySchema.parse({ category: "other", note: "  why  " })).toEqual({ category: "other", note: "why" });
  });

  it.each([
    ["no category", {}],
    ["unknown category", { category: "rude" }],
    ["note too long", { category: "spam", note: "x".repeat(501) }],
    ["NUL in note", { category: "spam", note: "a\u0000" }],
  ])("rejects %s", (_n, input) => {
    expect(reportBodySchema.safeParse(input).success).toBe(false);
  });
});

describe("paging and moderator inputs", () => {
  it("bounds the comment list", () => {
    expect(commentListQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });
    expect(commentListQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(commentListQuerySchema.safeParse({ offset: "-1" }).success).toBe(false);
  });

  it("only allows the two real report effects, and requires a reason for them", () => {
    expect(actionReportSchema.safeParse({ effect: "remove_comment", reason: "x" }).success).toBe(true);
    expect(actionReportSchema.safeParse({ effect: "unpublish_submission", reason: "x" }).success).toBe(true);
    expect(actionReportSchema.safeParse({ effect: "ban_user", reason: "x" }).success).toBe(false);
    expect(actionReportSchema.safeParse({ effect: "remove_comment", reason: " " }).success).toBe(false);
  });

  it("lets a dismissal omit its reason", () => {
    expect(optionalReasonSchema.parse({})).toEqual({ reason: null });
    expect(optionalReasonSchema.parse({ reason: "  fine " })).toEqual({ reason: "fine" });
    expect(optionalReasonSchema.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
  });

  it("defaults the report queue to open reports", () => {
    expect(reportQueueQuerySchema.parse({})).toEqual({ status: "open", limit: 25, offset: 0 });
    expect(reportQueueQuerySchema.safeParse({ status: "closed" }).success).toBe(false);
  });
});
