import { describe, expect, it } from "vitest";
import { parseIfMatch, createProjectSchema, updateProjectSchema, renameProjectSchema } from "./validation";
import { emptyDocument } from "@/editor/document";

describe("parseIfMatch", () => {
  it("accepts quoted, weak, and bare version numbers", () => {
    expect(parseIfMatch('"3"')).toBe(3);
    expect(parseIfMatch('W/"12"')).toBe(12);
    expect(parseIfMatch("7")).toBe(7);
    expect(parseIfMatch('  "1"  ')).toBe(1);
  });

  it("rejects anything else", () => {
    for (const bad of [null, "", "abc", '"1.5"', "-1", '"1", "2"', "*", "1234567890123", '"3" OR 1=1']) {
      expect(parseIfMatch(bad)).toBeNull();
    }
  });
});

describe("project schemas", () => {
  const doc = emptyDocument(100, 50);
  const id = "00000000-0000-4000-8000-000000000001";

  it("accepts a valid create body and defaults the name", () => {
    const parsed = createProjectSchema.parse({ sourceImageId: id, document: doc });
    expect(parsed.name).toBeUndefined();
  });

  it("rejects a non-uuid image id and an invalid document", () => {
    expect(createProjectSchema.safeParse({ sourceImageId: "nope", document: doc }).success).toBe(false);
    expect(createProjectSchema.safeParse({ sourceImageId: id, document: { ...doc, layers: [{ type: "x" }] } }).success).toBe(false);
    expect(updateProjectSchema.safeParse({ document: { schemaVersion: 2 } }).success).toBe(false);
  });

  it("trims names and bounds their length", () => {
    expect(renameProjectSchema.parse({ name: "  Holiday  " }).name).toBe("Holiday");
    expect(renameProjectSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(renameProjectSchema.safeParse({ name: "x".repeat(81) }).success).toBe(false);
  });
});
