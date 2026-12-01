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
