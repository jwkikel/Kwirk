import { createHash, timingSafeEqual } from "node:crypto";
import { logError } from "@/lib/log";
import { runMaintenance } from "@/modules/maintenance/service";

// Called by a scheduler (cron, a platform scheduler, a CI job), not by browsers: it authenticates
// with a shared secret in the Authorization header and has no cookies or same-origin concerns.
//
//   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://your.site/api/v1/internal/maintenance
//
// With no CRON_SECRET configured the endpoint doesn't exist (404), so it can't be left open by accident.

const MIN_SECRET_LENGTH = 24;
const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Constant-time comparison (of digests, so the length of the secret isn't revealed either). */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) return json({ error: { code: "not_found", message: "Not found." } }, 404);

  const header = req.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!given || !sameSecret(given, secret)) {
    return json({ error: { code: "unauthenticated", message: "Unauthorized." } }, 401);
  }

  try {
    return json(await runMaintenance(), 200);
  } catch (e) {
    logError("maintenance_failed", e);
    return json({ error: { code: "internal_error", message: "Maintenance failed." } }, 500);
  }
}
