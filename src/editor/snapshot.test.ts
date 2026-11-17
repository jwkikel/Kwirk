import { describe, expect, it } from "vitest";
import { fitSnapshot } from "./snapshot";

const blobOf = (bytes: number, type = "image/png") => new Blob([new Uint8Array(bytes)], { type });

describe("fitSnapshot", () => {
  it("uses a lossless PNG at full size when it fits", async () => {
    const calls: [number, string][] = [];
    const out = await fitSnapshot(async (scale, type) => (calls.push([scale, type]), blobOf(100, type)), 1000);
    expect(calls).toEqual([[1, "image/png"]]);
    expect(out.type).toBe("image/png");
  });

  it("falls back to WebP at full size before giving up resolution", async () => {
    const calls: [number, string][] = [];
    const out = await fitSnapshot(
      async (scale, type) => (calls.push([scale, type]), blobOf(type === "image/png" ? 5000 : 500, type)),
      1000,
    );
    expect(calls).toEqual([
      [1, "image/png"],
      [1, "image/webp"],
    ]);
    expect(out.type).toBe("image/webp");
  });

  it("shrinks by a quarter at a time until something fits", async () => {
    const scales: number[] = [];
    // Size is proportional to the pixel count, i.e. to scale squared.
    const out = await fitSnapshot(async (scale, type) => {
      scales.push(scale);
      return blobOf(Math.round(4000 * scale * scale), type);
    }, 1000);
    expect(scales.slice(0, 4)).toEqual([1, 1, 0.75, 0.75]);
    expect(out.size).toBeLessThanOrEqual(1000);
    expect(scales[scales.length - 1]).toBeLessThan(1);
  });

  it("throws a clear error when nothing ever fits", async () => {
    let calls = 0;
    await expect(
      fitSnapshot(async (_s, type) => (calls++, blobOf(10_000, type)), 1000, 3),
    ).rejects.toThrow(/too large to submit/);
    expect(calls).toBe(6); // 3 attempts x 2 formats: it stops rather than looping forever
  });

  it("accepts a blob of exactly the limit", async () => {
    await expect(fitSnapshot(async (_s, t) => blobOf(1000, t), 1000)).resolves.toBeDefined();
  });
});
