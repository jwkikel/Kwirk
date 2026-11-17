import { describe, expect, it } from "vitest";
import {
  MAX_TAGS,
  PAGE_SIZE_DEFAULT,
  PAGE_SIZE_MAX,
  clampPageSize,
  decodeCursor,
  decodeSubmissionFields,
  encodeCursor,
  isValidTag,
  normalizeTag,
  submissionFieldsSchema,
} from "./validation";

describe("normalizeTag", () => {
  it.each([
    ["Summer Vibes!", "summer-vibes"],
    ["  UPPER  ", "upper"],
    ["snake_case_tag", "snake-case-tag"],
    ["a---b", "a-b"],
    ["-edge-", "edge"],
    ["café", "caf"],
    ["<script>alert(1)</script>", "scriptalert1script"],
    ["100%", "100"],
    ["", ""],
  ])("%j becomes %j", (input, expected) => {
    expect(normalizeTag(input)).toBe(expected);
  });

  it("only ever produces characters safe to use in a LIKE pattern", () => {
    for (const nasty of ["%", "_", "\\", "' OR 1=1 --", "a%b_c", "\u0000", "%_%_%"]) {
      expect(normalizeTag(nasty)).toMatch(/^[a-z0-9-]*$/);
    }
  });
});

describe("isValidTag", () => {
  it("enforces length and shape", () => {
    expect(isValidTag("ok")).toBe(true);
    expect(isValidTag("summer-vibes-2026")).toBe(true);
    expect(isValidTag("a")).toBe(false);
    expect(isValidTag("a".repeat(25))).toBe(false);
    expect(isValidTag("-bad")).toBe(false);
    expect(isValidTag("bad-")).toBe(false);
    expect(isValidTag("Upper")).toBe(false);
  });
});

describe("submissionFieldsSchema", () => {
  const ok = { title: "My piece", description: "", tags: [] as string[], guidelinesAccepted: true as const };

  it("accepts a minimal valid submission and defaults the optional fields", () => {
    const parsed = submissionFieldsSchema.parse({ title: "T", guidelinesAccepted: true });
    expect(parsed).toEqual({ title: "T", description: "", tags: [], guidelinesAccepted: true });
  });

  it("requires an explicit acceptance of the guidelines", () => {
    for (const v of [false, undefined, "true", 1, null]) {
      expect(submissionFieldsSchema.safeParse({ ...ok, guidelinesAccepted: v }).success).toBe(false);
    }
  });

  it("trims and bounds the title and description", () => {
    expect(submissionFieldsSchema.parse({ ...ok, title: "  Hi  " }).title).toBe("Hi");
    expect(submissionFieldsSchema.safeParse({ ...ok, title: "   " }).success).toBe(false);
    expect(submissionFieldsSchema.safeParse({ ...ok, title: "x".repeat(81) }).success).toBe(false);
    expect(submissionFieldsSchema.safeParse({ ...ok, description: "x".repeat(501) }).success).toBe(false);
  });

  it("normalises and de-duplicates tags, and caps how many are allowed", () => {
    const parsed = submissionFieldsSchema.parse({ ...ok, tags: ["Summer", "summer", "Big Sky", "  "] });
    expect(parsed.tags).toEqual(["summer", "big-sky"]);
    const tooMany = Array.from({ length: MAX_TAGS + 1 }, (_, i) => `tag-${i}`);
    expect(submissionFieldsSchema.safeParse({ ...ok, tags: tooMany }).success).toBe(false);
  });

  it("rejects tags that cannot be made valid", () => {
    expect(submissionFieldsSchema.safeParse({ ...ok, tags: ["a"] }).success).toBe(false); // too short
    expect(submissionFieldsSchema.safeParse({ ...ok, tags: ["x".repeat(30)] }).success).toBe(false);
    expect(submissionFieldsSchema.safeParse({ ...ok, tags: [123] }).success).toBe(false);
    expect(submissionFieldsSchema.safeParse({ ...ok, tags: "nope" }).success).toBe(false);
  });
});

describe("decodeSubmissionFields", () => {
  it("turns multipart strings into the schema's shape", () => {
    const decoded = decodeSubmissionFields({
      title: "T",
      description: "D",
      tags: JSON.stringify(["a-b", "c-d"]),
      guidelinesAccepted: "true",
    });
    expect(submissionFieldsSchema.parse(decoded)).toMatchObject({ title: "T", tags: ["a-b", "c-d"] });
  });

  it("treats anything but the string 'true' as not accepted", () => {
    for (const v of ["false", "TRUE", "1", "yes", ""]) {
      const parsed = submissionFieldsSchema.safeParse(decodeSubmissionFields({ title: "T", guidelinesAccepted: v }));
      expect(parsed.success).toBe(false);
    }
  });

  it("reports malformed tag JSON as a validation failure, not a crash", () => {
    const decoded = decodeSubmissionFields({ title: "T", tags: "{not json", guidelinesAccepted: "true" });
    expect(submissionFieldsSchema.safeParse(decoded).success).toBe(false);
  });
});

describe("cursors", () => {
  const cursor = { ts: "2026-11-16T17:30:00.123456Z", id: "00000000-0000-4000-8000-000000000001" };

  it("round-trips, with and without a like count", () => {
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor(encodeCursor({ ...cursor, likes: 7 }))).toEqual({ ...cursor, likes: 7 });
    expect(decodeCursor(encodeCursor({ ...cursor, likes: 0 }))?.likes).toBe(0);
  });

  it("rejects anything we did not produce", () => {
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    for (const bad of [
      "",
      "garbage",
      "!!!",
      b64({}),
      b64({ ...cursor, ts: "yesterday" }),
      b64({ ...cursor, ts: "2026-11-16T17:30:00Z" }), // missing microseconds
      b64({ ...cursor, id: "not-a-uuid" }),
      b64({ ...cursor, likes: -1 }),
      b64({ ...cursor, likes: "5" }),
      b64({ ...cursor, ts: "2026-11-16T17:30:00.123456Z'; DROP TABLE submissions; --" }),
      Buffer.from("not json").toString("base64url"),
    ]) {
      expect(decodeCursor(bad)).toBeNull();
    }
  });
});

describe("clampPageSize", () => {
  it("defaults, floors, and caps", () => {
    expect(clampPageSize(undefined)).toBe(PAGE_SIZE_DEFAULT);
    expect(clampPageSize(Number.NaN)).toBe(PAGE_SIZE_DEFAULT);
    expect(clampPageSize(0)).toBe(1);
    expect(clampPageSize(-5)).toBe(1);
    expect(clampPageSize(10.9)).toBe(10);
    expect(clampPageSize(10_000)).toBe(PAGE_SIZE_MAX);
  });
});
