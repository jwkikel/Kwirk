import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_DIMENSION, MAX_UPLOAD_BYTES } from "./limits";

// Browser-only helpers for loading a user image.

export class ImageLoadError extends Error {}

export interface LoadedImage {
  blob: Blob;
  width: number;
  height: number;
}

/** Longest-side cap. Returns the original size when it already fits. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= max) return { width, height };
  const k = max / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Validate, decode, and downscale (if needed) a user-selected file. */
export async function loadImageFile(file: File): Promise<LoadedImage> {
  if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    throw new ImageLoadError("Please choose a PNG, JPEG, or WebP image.");
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new ImageLoadError(`That image is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ImageLoadError("That file couldn't be read as an image.");
  }

  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, MAX_IMAGE_DIMENSION);
    if (width === bitmap.width && height === bitmap.height) {
      return { blob: file, width, height };
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
    const type = file.type === "image/jpeg" ? "image/jpeg" : "image/png";
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
    if (!blob) throw new ImageLoadError("Couldn't resize that image.");
    return { blob, width, height };
  } finally {
    bitmap.close();
  }
}
