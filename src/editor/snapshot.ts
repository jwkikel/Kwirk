/** Aim below the server's 10 MB upload limit, leaving room for the multipart framing. */
export const SNAPSHOT_MAX_BYTES = 9 * 1024 * 1024;

/**
 * Produce a rendering that fits the upload limit. A lossless PNG of a large photo can easily be
 * tens of megabytes, so: try PNG, then lossy WebP (which keeps transparency), and if neither fits,
 * shrink the picture by a quarter and try again.
 *
 * `render(scale, mimeType)` is supplied by the caller (the canvas); keeping this logic separate
 * means it can be tested without one.
 */
export async function fitSnapshot(
  render: (scale: number, mimeType: "image/png" | "image/webp") => Promise<Blob>,
  maxBytes: number = SNAPSHOT_MAX_BYTES,
  maxAttempts = 6,
): Promise<Blob> {
  let scale = 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    for (const type of ["image/png", "image/webp"] as const) {
      const blob = await render(scale, type);
      if (blob.size <= maxBytes) return blob;
    }
    scale *= 0.75;
  }
  throw new Error("This image is too large to submit, even after shrinking it.");
}
