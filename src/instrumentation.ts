// Runs once when the server starts (before it accepts requests).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // `next build` also loads this file; configuration only matters for a running server.
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.NODE_ENV !== "production") return;
  // Tests and local trials run a production build without real services. Opt out explicitly.
  if (process.env.SKIP_CONFIG_CHECK === "1") return;

  const { configProblems, configWarnings } = await import("@/lib/env");
  const problems = configProblems(process.env);
  if (problems.length > 0) {
    // Exit rather than throw: a throw here leaves the server running and answering every request
    // with a 500, which looks like a healthy process to some supervisors. Exiting makes the
    // misconfiguration impossible to miss (the container stops, the deploy fails).
    console.error(`Invalid production configuration:\n  - ${problems.join("\n  - ")}\nSee .env.example. Refusing to start.`);
    process.exit(1);
  }
  for (const w of configWarnings(process.env)) console.warn(`[config] ${w}`);
}
