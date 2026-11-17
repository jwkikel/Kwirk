// A hook for scanning uploaded images for abusive content (CSAM hash matching, malware, nudity
// classifiers...). No scanner is bundled: which service to use, and the legal duties that come
// with hosting user images, are decisions for the operator (docs/05, open questions 11 and 18).
// Implement `ImageScanner` for the chosen service and install it with `setScanner` at startup.
//
// It runs on the sanitised bytes that would be stored (after decoding and re-encoding), for every
// image saved, before anything is written.

export type ScanVerdict = { ok: true } | { ok: false; reason: string };

export interface ImageScanner {
  scan(data: Buffer, context: { ownerId: string }): Promise<ScanVerdict>;
}

class NoopScanner implements ImageScanner {
  async scan(): Promise<ScanVerdict> {
    return { ok: true };
  }
}

let current: ImageScanner = new NoopScanner();

export const getScanner = (): ImageScanner => current;

export function setScanner(scanner: ImageScanner | undefined): void {
  current = scanner ?? new NoopScanner();
}
