import { sql } from "drizzle-orm";
import { db } from "@/db";
import { logError } from "@/lib/log";

// Must run on every request: a statically generated copy would report "ok" forever.
export const dynamic = "force-dynamic";

// Readiness check for load balancers and orchestrators: 200 only when the database answers.
// Reveals no details beyond ok / not ok.
export async function GET() {
  try {
    await Promise.race([
      db.execute(sql`select 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000)),
    ]);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    logError("health_check_failed", e);
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
