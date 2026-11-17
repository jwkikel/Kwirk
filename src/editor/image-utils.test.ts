import { describe, expect, it } from "vitest";
import { fitWithin } from "./image-utils";

describe("fitWithin", () => {
  it("leaves images that already fit", () => {
    expect(fitWithin(800, 600, 4096)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(4096, 4096, 4096)).toEqual({ width: 4096, height: 4096 });
  });

  it("scales the longest side down, preserving aspect ratio", () => {
    expect(fitWithin(8192, 4096, 4096)).toEqual({ width: 4096, height: 2048 });
    expect(fitWithin(3000, 6000, 4096)).toEqual({ width: 2048, height: 4096 });
  });

  it("never returns a zero dimension", () => {
    expect(fitWithin(100000, 1, 4096).height).toBe(1);
  });
});
