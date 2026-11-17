import { createHash } from "node:crypto";
import sharp from "sharp";
import { HttpError } from "@/lib/authz";
import { MAX_IMAGE_DIMENSION, MAX_UPLOAD_BYTES } from "@/editor/limits";

/** Decoded pixel budget. A tiny file can declare enormous dimensions (a decompression bomb). */
export const MAX_INPUT_PIXELS = 64_000_000;

const FORMATS = {
  png: { mime: "image/png", ext: "png" },
  jpeg: { mime: "image/jpeg", ext: "jpg" },
  webp: { mime: "image/webp", ext: "webp" },
} as const;
type Format = keyof typeof FORMATS;

export class ImageRejectedError extends HttpError {
  constructor(message: string) {
    super(422, "invalid_image", message);
  }
}

export interface ProcessedImage {
  data: Buffer;
  mimeType: string;
  ext: "png" | "jpg" | "webp";
  width: number;
  height: number;
  contentHash: string;
}

export interface ProcessOptions {
  maxBytes?: number;
  maxDimension?: number;
  /** "keep" re-encodes in the same format; "webp" converts (used for thumbnails). */
  output?: "keep" | "webp";
}

// Decoding is memory-hungry. Cap how many images are processed at once so a burst of uploads
// queues instead of exhausting memory.
const MAX_CONCURRENT = 4;
let active = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
  active += 1;
  try {
    return await fn();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

/**
 * Treat the input as hostile. The claimed MIME type and file name are ignored: the real format is
 * decoded from the bytes, only PNG/JPEG/WebP are accepted, and the pixels are decoded and
 * re-encoded from scratch. Re-encoding drops everything that is not pixel data (EXIF/GPS, ICC
 * oddities, trailing bytes, and anything polyglot-style appended to the file).
 */
export async function processImage(input: Buffer, options: ProcessOptions = {}): Promise<ProcessedImage> {
  const maxBytes = options.maxBytes ?? MAX_UPLOAD_BYTES;
  const maxDimension = options.maxDimension ?? MAX_IMAGE_DIMENSION;

  if (input.length === 0) throw new ImageRejectedError("That file is empty.");
  if (input.length > maxBytes) {
    throw new HttpError(413, "file_too_large", `Images can be at most ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
  }

  return withSlot(async () => {
    const decodeOptions = { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" as const };

    let format: string | undefined;
    try {
      const meta = await sharp(input, decodeOptions).metadata();
      format = meta.format;
      if (!meta.width || !meta.height) throw new Error("no dimensions");
    } catch {
      throw new ImageRejectedError("That file isn't a readable image, or it's too large to process.");
    }
    if (!format || !(format in FORMATS)) {
      throw new ImageRejectedError("Only PNG, JPEG, and WebP images are supported.");
    }
    const sourceFormat = format as Format;
    const target: Format = options.output === "webp" ? "webp" : sourceFormat;

    try {
      // animated: false decodes only the first frame of animated WebP. rotate() applies the EXIF
      // orientation to the pixels, so dropping the metadata afterwards does not rotate the image.
      let pipeline = sharp(input, { ...decodeOptions, animated: false })
        .rotate()
        .resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true });

      pipeline =
        target === "png"
          ? pipeline.png({ compressionLevel: 9 })
          : target === "jpeg"
            ? pipeline.jpeg({ quality: 90, mozjpeg: true })
            : pipeline.webp({ quality: options.output === "webp" ? 80 : 90 });

      // No withMetadata(): sharp strips all metadata from the output by default.
      const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
      return {
        data,
        mimeType: FORMATS[target].mime,
        ext: FORMATS[target].ext,
        width: info.width,
        height: info.height,
        contentHash: createHash("sha256").update(data).digest("hex"),
      };
    } catch {
      throw new ImageRejectedError("That image couldn't be processed. It may be corrupt.");
    }
  });
}
