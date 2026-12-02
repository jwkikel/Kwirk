import type { Instrumentation } from "next";
import { logError, pathOnly } from "./lib/log";

// Called by Next.js for every error it catches while serving a request that the application did not
// handle itself: a page that throws while rendering, a route handler or server action that throws.
// One structured line per error goes to the log (see src/lib/log.ts for what is and isn't recorded).
// Point your log platform's alerts at `"event":"request_error"`.
export const onRequestError: Instrumentation.onRequestError = (err, request, context) => {
  const digest =
    typeof err === "object" && err !== null && "digest" in err ? String((err as { digest: unknown }).digest) : undefined;
  logError("request_error", err, {
    method: request.method,
    // The query string is dropped: password-reset and email links carry their token there.
    path: pathOnly(request.path),
    route: context.routePath,
    routeType: context.routeType,
    ...(digest && { digest }),
  });
};

// Runs once when the server starts (before it accepts requests).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // `next build` also loads this file; configuration only matters for a running server.
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.NODE_ENV !== "production") return;
  // Tests and local trials run a production build without real services. Opt out explicitly.
  if (process.env.SKIP_CONFIG_CHECK === "1") return;

  const { checkProductionConfig } = await import("./instrumentation-node");
  checkProductionConfig();
}
