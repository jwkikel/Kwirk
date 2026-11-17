import { describe, expect, it } from "vitest";
import {
  assertTransition,
  canDecide,
  canTransition,
  InvalidTransitionError,
  isPublic,
} from "./submission-state";

describe("submission state machine", () => {
  it("allows the documented transitions", () => {
    expect(canTransition("pending", "approved")).toBe(true);
    expect(canTransition("pending", "rejected")).toBe(true);
    expect(canTransition("pending", "withdrawn")).toBe(true);
    expect(canTransition("approved", "unpublished")).toBe(true);
  });

  it("rejects everything else", () => {
    expect(canTransition("rejected", "approved")).toBe(false);
    expect(canTransition("approved", "rejected")).toBe(false);
    expect(canTransition("withdrawn", "pending")).toBe(false);
    expect(canTransition("unpublished", "approved")).toBe(false);
    expect(() => assertTransition("rejected", "approved")).toThrow(InvalidTransitionError);
  });

  it("blocks self-review", () => {
    expect(canDecide("a", "a")).toBe(false);
    expect(canDecide("a", "b")).toBe(true);
  });

  it("treats only approved as public", () => {
    expect(isPublic("approved")).toBe(true);
    for (const s of ["pending", "rejected", "withdrawn", "unpublished"] as const) {
      expect(isPublic(s)).toBe(false);
    }
  });
});
