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

// An advisory scanner never blocks anything. It returns category names (e.g. "sexual", "violence")
// that a moderator should look at; an empty list means nothing was found. It runs when a
// submission is created. If it fails or is not configured the submission goes ahead unflagged
// (fails open), because a human reviews every submission anyway.
export interface AdvisoryScanner {
  flags(data: Buffer): Promise<string[]>;
}

let advisory: AdvisoryScanner | null | undefined; // undefined: not decided yet; null: none

export function setAdvisoryScanner(scanner: AdvisoryScanner | null | undefined): void {
  advisory = scanner;
}

/** The installed advisory scanner, or one built from OPENAI_API_KEY, or null. */
export async function getAdvisoryScanner(): Promise<AdvisoryScanner | null> {
  if (advisory !== undefined) return advisory;
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null; // not cached: the key may be set later in tests
  const { createOpenAiScanner } = await import("./openai-moderation");
  return createOpenAiScanner(key);
}

let current: ImageScanner = new NoopScanner();

export const getScanner = (): ImageScanner => current;

export function setScanner(scanner: ImageScanner | undefined): void {
  current = scanner ?? new NoopScanner();
}
