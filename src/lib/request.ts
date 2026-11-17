import type { z } from "zod";
import { ApiError } from "@/lib/errors";
import type { Limiter } from "@/lib/rate-limit";

// Request parsing helpers. Kept free of database and session imports so they can be unit tested
// on their own; `api.ts` re-exports them for route handlers.

export const MAX_BODY_BYTES = 64 * 1024;
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/**
 * Read a request body, giving up as soon as it exceeds `max` bytes. Content-Length can be absent
 * or wrong (chunked uploads), so the limit is enforced while streaming, not just by the header.
 */
export async function readCapped(req: Request, max: number): Promise<Buffer> {
  const reader = req.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new ApiError(413, "file_too_large", "That upload is too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Read a single uploaded file (multipart field "file"), enforcing a size cap before parsing. */
export async function readUpload(req: Request, maxFileBytes: number): Promise<Buffer> {
  return (await readMultipart(req, maxFileBytes)).file;
}

/**
 * Read a multipart request containing one file (field "file") and any number of text fields.
 * Non-file fields are returned as strings; the size cap is enforced before and while reading.
 */
export async function readMultipart(
  req: Request,
  maxFileBytes: number,
): Promise<{ file: Buffer; fields: Record<string, string> }> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data")) {
    throw new ApiError(400, "expected_multipart", "Send the image as multipart/form-data.");
  }
  const cap = maxFileBytes + MULTIPART_OVERHEAD_BYTES;
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) {
    throw new ApiError(413, "file_too_large", "That upload is too large.");
  }

  const body = await readCapped(req, cap);
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(body), { headers: { "content-type": type } }).formData();
  } catch {
    throw new ApiError(400, "invalid_multipart", "The upload couldn't be read.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new ApiError(422, "validation_error", "Choose an image to upload.", { file: "Choose an image to upload." });
  }
  const fields: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") fields[key] = value;
  }
  return { file: Buffer.from(await file.arrayBuffer()), fields };
}

/** Parse and validate a JSON request body. Throws 400 for bad JSON and 422 for invalid fields. */
export async function parseBody<S extends z.ZodType>(
  req: Request,
  schema: S,
  maxBytes = MAX_BODY_BYTES,
): Promise<z.infer<S>> {
  const text = await req.text();
  if (Buffer.byteLength(text) > maxBytes) throw new ApiError(400, "body_too_large", "Request body is too large.");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "Request body must be valid JSON.");
  }
  return validateFields(schema, raw);
}

/** Validate already-parsed input (a JSON body, multipart fields, or a query string). */
export function validateFields<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const fields: Record<string, string> = {};
    for (const issue of result.error.issues) {
      const key = issue.path.join(".") || "_";
      fields[key] ??= issue.message;
    }
    throw new ApiError(422, "validation_error", "Some fields are invalid.", fields);
  }
  return result.data;
}

/** The query string as a plain object (repeated keys keep the last value). */
export const queryOf = (req: Request): Record<string, string> =>
  Object.fromEntries(new URL(req.url).searchParams);

/**
 * The client's address as seen by the outermost trusted proxy.
 *
 * Each proxy appends the address it received the connection from to X-Forwarded-For, so only
 * entries added by *our* proxies can be trusted; anything a client put at the front is theirs.
 * `hops` is how many trusted proxies sit in front of the app (TRUSTED_PROXY_HOPS, default 1): the
 * client is the entry that many places from the right. 0 ignores forwarding headers entirely.
 */
export function clientIp(req: Request, hops = trustedProxyHops()): string {
  if (hops <= 0) return "unknown";
  const entries = (req.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  // Fewer entries than hops means the request did not pass through all the proxies we expect;
  // fall back to the leftmost entry we do have rather than a shared "unknown" bucket.
  const picked = entries[Math.max(0, entries.length - hops)] ?? req.headers.get("x-real-ip")?.trim();
  return picked || "unknown";
}

function trustedProxyHops(): number {
  const n = Number(process.env.TRUSTED_PROXY_HOPS ?? "1");
  return Number.isInteger(n) && n >= 0 ? n : 1;
}

/** Count an attempt against `limiter`; throws 429 with Retry-After when over the limit. */
export async function enforceLimit(limiter: Limiter, key: string): Promise<void> {
  const r = await limiter.check(key);
  if (!r.ok) {
    throw new ApiError(429, "rate_limited", "Too many attempts. Please try again later.", undefined, {
      "Retry-After": String(r.retryAfterSec),
    });
  }
}
