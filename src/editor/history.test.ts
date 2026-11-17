import { describe, expect, it } from "vitest";
import { COALESCE_MS, MAX_HISTORY, canRedo, canUndo, createHistory, push, redo, undo } from "./history";

describe("history", () => {
  it("pushes, undoes and redoes", () => {
    let h = createHistory(0);
    h = push(h, 1);
    h = push(h, 2);
    expect(h.present).toBe(2);
    h = undo(h);
    expect(h.present).toBe(1);
    h = undo(h);
    expect(h.present).toBe(0);
    expect(canUndo(h)).toBe(false);
    h = redo(h);
    expect(h.present).toBe(1);
    expect(canRedo(h)).toBe(true);
  });

  it("clears the redo stack on a new edit", () => {
    let h = push(push(createHistory(0), 1), 2);
    h = undo(h);
    h = push(h, 9);
    expect(canRedo(h)).toBe(false);
    expect(h.present).toBe(9);
  });

  it("ignores identical states", () => {
    const h = createHistory({ a: 1 });
    expect(push(h, h.present)).toBe(h);
  });

  it("is a no-op when there is nothing to undo or redo", () => {
    const h = createHistory(0);
    expect(undo(h)).toBe(h);
    expect(redo(h)).toBe(h);
  });

  it("coalesces a continuous run of same-key edits into one step (sliding window)", () => {
    let h = createHistory(0);
    h = push(h, 1, { key: "slider", now: 1000 });
    h = push(h, 2, { key: "slider", now: 1000 + COALESCE_MS - 1 });
    h = push(h, 3, { key: "slider", now: 1000 + 2 * COALESCE_MS - 2 }); // within window of previous edit
    expect(h.past).toEqual([0]);
    expect(h.present).toBe(3);
    h = undo(h);
    expect(h.present).toBe(0);
  });

  it("starts a new step after a pause of COALESCE_MS", () => {
    let h = createHistory(0);
    h = push(h, 1, { key: "slider", now: 1000 });
    h = push(h, 2, { key: "slider", now: 1000 + COALESCE_MS });
    expect(h.past).toEqual([0, 1]);
    h = undo(h);
    expect(h.present).toBe(1);
  });

  it("does not coalesce different keys or unkeyed edits", () => {
    let h = createHistory(0);
    h = push(h, 1, { key: "a", now: 0 });
    h = push(h, 2, { key: "b", now: 1 });
    h = push(h, 3, { now: 2 });
    h = push(h, 4, { now: 3 });
    expect(h.past).toEqual([0, 1, 2, 3]);
  });

  it("caps the stack", () => {
    let h = createHistory(0);
    for (let i = 1; i <= MAX_HISTORY + 20; i++) h = push(h, i);
    expect(h.past.length).toBe(MAX_HISTORY);
  });
});
