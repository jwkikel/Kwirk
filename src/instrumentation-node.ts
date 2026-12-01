import { configProblems, configWarnings } from "@/lib/env";

// Node-only startup checks, kept out of instrumentation.ts so the bundler's Edge Runtime analysis
// (which flags `process.exit`) never sees them.
export function checkProductionConfig(): void {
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
