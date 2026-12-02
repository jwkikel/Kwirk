// Calls the maintenance endpoint (orphaned uploads, expired sessions and tokens, content of deleted
// accounts). Run it about hourly from any scheduler: cron, a systemd timer, a Kubernetes CronJob,
// or a cloud scheduler. It needs only Node 20+ (no dependencies), so it also runs inside the
// production image:
//
//   CRON_SECRET=... MAINTENANCE_URL=https://your.site node scripts/run-maintenance.mjs
//
// MAINTENANCE_URL falls back to APP_URL. It may be the site's address or the full endpoint address.
// Optional: MAINTENANCE_HEARTBEAT_URL is pinged after each successful run (see pingHeartbeat).
// Exit code 0: the run happened, or another run held the lock (nothing to do). Exit code 1: it did
// not work, and the scheduler should alert someone. Network errors and 5xx responses are retried.

import { pathToFileURL } from "node:url";

const PATH = "/api/v1/internal/maintenance";
const MIN_SECRET_LENGTH = 24;

/** The endpoint address for a site address or a full endpoint address. */
export function endpointFor(base) {
  const url = new URL(base);
  if (!url.pathname.endsWith(PATH)) url.pathname = url.pathname.replace(/\/+$/, "") + PATH;
  return url.toString();
}

/**
 * Makes the call, retrying transient failures. Returns { ok, message }. Never throws, so a caller
 * only has to look at `ok`. Secrets are never included in the message.
 */
export async function callMaintenance({
  base,
  secret,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  attempts = 3,
  timeoutMs = 120_000,
}) {
  if (!base) return { ok: false, message: "Set MAINTENANCE_URL (or APP_URL) to the site's address." };
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    return { ok: false, message: `Set CRON_SECRET (at least ${MIN_SECRET_LENGTH} characters), the same value the server uses.` };
  }
  let url;
  try {
    url = endpointFor(base);
  } catch {
    return { ok: false, message: "MAINTENANCE_URL is not a valid URL." };
  }

  let last = "no attempt was made";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        if (body.skipped) return { ok: true, message: "Another run is already in progress; nothing to do." };
        return { ok: true, message: `Done: ${JSON.stringify(body)}` };
      }
      // 404 (no secret set on the server) and 401 (wrong secret) will not fix themselves.
      if (res.status === 404) return { ok: false, message: "404: the server has no CRON_SECRET (or it is shorter than 24 characters), or the address is wrong." };
      if (res.status === 401) return { ok: false, message: "401: CRON_SECRET does not match the server's." };
      if (res.status < 500) return { ok: false, message: `Unexpected response ${res.status}.` };
      last = `server error ${res.status}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    if (attempt < attempts) await sleep(attempt * 5_000);
  }
  return { ok: false, message: `Failed after ${attempts} attempts (${last}).` };
}

/**
 * Tells a dead-man's-switch monitor that a run succeeded (a plain GET of `url`). Such monitors
 * (Healthchecks.io, Better Stack, Cronitor, UptimeRobot heartbeats, Azure/AWS equivalents) alert when
 * the ping does NOT arrive on schedule, which catches what failure emails cannot: a scheduler that
 * stopped running at all. Never throws and never fails the run; returns whether the ping was sent.
 */
export async function pingHeartbeat(url, fetchImpl = fetch) {
  if (!url) return false;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    return res.ok;
  } catch {
    return false;
  }
}

// Only act when run as a script, not when imported by a test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ok, message } = await callMaintenance({
    base: process.env.MAINTENANCE_URL || process.env.APP_URL,
    secret: process.env.CRON_SECRET,
  });
  (ok ? console.log : console.error)(`[maintenance] ${message}`);
  // Only after a successful run, so a missing ping means "not working", whatever the reason.
  if (ok && process.env.MAINTENANCE_HEARTBEAT_URL) {
    const sent = await pingHeartbeat(process.env.MAINTENANCE_HEARTBEAT_URL);
    if (!sent) console.error("[maintenance] The run worked, but the heartbeat ping could not be sent.");
  }
  process.exit(ok ? 0 : 1);
}
