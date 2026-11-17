import { crc32 } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { MAX_IMAGE_DIMENSION } from "@/editor/limits";
import { ImageRejectedError, processImage } from "./process";

const solid = (w: number, h: number, c = { r: 200, g: 30, b: 30 }) =>
  sharp({ create: { width: w, height: h, channels: 3, background: c } });

const png = (w = 100, h = 80) => solid(w, h).png().toBuffer();
const jpeg = (w = 100, h = 80) => solid(w, h).jpeg().toBuffer();
const webp = (w = 100, h = 80) => solid(w, h).webp().toBuffer();

const rejects = async (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { status?: number; code?: string });

describe("accepted formats", () => {
  it.each([
    ["png", png, "image/png", "png"],
    ["jpeg", jpeg, "image/jpeg", "jpg"],
    ["webp", webp, "image/webp", "webp"],
  ] as const)("re-encodes %s in the same format", async (_name, make, mime, ext) => {
    const input = await make();
    const out = await processImage(input);
    expect(out.mimeType).toBe(mime);
    expect(out.ext).toBe(ext);
    expect([out.width, out.height]).toEqual([100, 80]);
    expect(out.contentHash).toMatch(/^[0-9a-f]{64}$/);
    const meta = await sharp(out.data).metadata();
    expect([meta.width, meta.height]).toEqual([100, 80]);
  });
});

describe("rejected inputs", () => {
  it("rejects empty input and non-images regardless of what they claim to be", async () => {
    expect(await rejects(processImage(Buffer.alloc(0)))).toMatchObject({ status: 422, code: "invalid_image" });
    expect(await rejects(processImage(Buffer.from("just some text, not an image")))).toMatchObject({ code: "invalid_image" });
    expect(await rejects(processImage(Buffer.from("MZ\x90\x00 pretend this is an exe")))).toMatchObject({ code: "invalid_image" });
  });

  it("rejects SVG (can carry scripts and external references)", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10"/></svg>');
    expect(await rejects(processImage(svg))).toBeInstanceOf(ImageRejectedError);
  });

  it("rejects formats that are real images but unsupported (GIF, TIFF)", async () => {
    const gif = await solid(10, 10).gif().toBuffer();
    const tiff = await solid(10, 10).tiff().toBuffer();
    expect(await rejects(processImage(gif))).toMatchObject({ code: "invalid_image" });
    expect(await rejects(processImage(tiff))).toMatchObject({ code: "invalid_image" });
  });

  it("rejects truncated and corrupt files", async () => {
    const good = await png(200, 200);
    expect(await rejects(processImage(good.subarray(0, Math.floor(good.length / 2))))).toMatchObject({ code: "invalid_image" });
    const corrupt = Buffer.from(good);
    corrupt.fill(0xff, 40, 80);
    expect(await rejects(processImage(corrupt))).toMatchObject({ code: "invalid_image" });
  });

  it("rejects a decompression bomb: a tiny file that declares enormous dimensions", async () => {
    const bomb = Buffer.from(await png(10, 10));
    // Rewrite IHDR width/height to 30000x30000 (900M pixels) and fix its CRC so the header is valid.
    bomb.writeUInt32BE(30_000, 16);
    bomb.writeUInt32BE(30_000, 20);
    bomb.writeUInt32BE(crc32(bomb.subarray(12, 29)), 29);
    expect(bomb.length).toBeLessThan(1000);
    const started = Date.now();
    expect(await rejects(processImage(bomb))).toMatchObject({ code: "invalid_image" });
    expect(Date.now() - started).toBeLessThan(2000); // refused up front, not after trying to decode
  });

  it("rejects files over the byte limit with 413", async () => {
    const err = await rejects(processImage(await png(300, 300), { maxBytes: 100 }));
    expect(err).toMatchObject({ status: 413, code: "file_too_large" });
  });
});

describe("sanitising", () => {
  it("strips EXIF metadata from the output", async () => {
    const marker = "SECRET-CAMERA-OWNER-NAME";
    const input = await solid(120, 80).jpeg().withExif({ IFD0: { Copyright: marker, Artist: marker } }).toBuffer();
    expect(input.includes(Buffer.from(marker))).toBe(true); // the test input really carries it

    const out = await processImage(input);
    expect(out.data.includes(Buffer.from(marker))).toBe(false);
    const meta = await sharp(out.data).metadata();
    expect(meta.exif).toBeUndefined();
  });

  it("applies EXIF orientation to the pixels before stripping it", async () => {
    // 200x100 with orientation 6 (rotate 90 degrees) displays as 100x200.
    const input = await solid(200, 100).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const out = await processImage(input);
    expect([out.width, out.height]).toEqual([100, 200]);
    expect((await sharp(out.data).metadata()).orientation).toBeUndefined();
  });

  it("drops data appended after the image (polyglot payloads)", async () => {
    const trailer = Buffer.from("<?php system($_GET['c']); ?> HIDDEN-PAYLOAD");
    const input = Buffer.concat([await png(), trailer]);
    expect(input.includes(trailer)).toBe(true);
    const out = await processImage(input);
    expect(out.data.includes(Buffer.from("HIDDEN-PAYLOAD"))).toBe(false);
  });

  it("produces different bytes than the input (it is genuinely re-encoded)", async () => {
    const input = await png(64, 64);
    const out = await processImage(input);
    expect(out.data.equals(input)).toBe(false);
  });
});

describe("sizing", () => {
  it("downscales the longest side to the maximum, keeping aspect ratio", async () => {
    const out = await processImage(await png(5000, 3000));
    expect(out.width).toBe(MAX_IMAGE_DIMENSION);
    expect(out.height).toBe(Math.round((3000 / 5000) * MAX_IMAGE_DIMENSION));
  });

  it("never upscales small images", async () => {
    const out = await processImage(await png(50, 40));
    expect([out.width, out.height]).toEqual([50, 40]);
  });

  it("makes WebP thumbnails within the requested size", async () => {
    const out = await processImage(await png(1200, 800), { output: "webp", maxDimension: 320 });
    expect(out.mimeType).toBe("image/webp");
    expect(Math.max(out.width, out.height)).toBe(320);
    expect(out.data.length).toBeLessThan(20_000);
  });

  it("keeps working when many images are processed at once", async () => {
    const inputs = await Promise.all(Array.from({ length: 12 }, () => png(400, 300)));
    const outs = await Promise.all(inputs.map((i) => processImage(i)));
    expect(outs).toHaveLength(12);
    expect(outs.every((o) => o.width === 400)).toBe(true);
  });
});
