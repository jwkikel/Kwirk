import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: "list",
  globalTeardown: "./e2e/global-teardown.ts",
  use: { baseURL: "http://localhost:3000", trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  // Tests run against a production build: the dev server compiles each route on first request,
  // which made timing-sensitive tests flaky under parallel workers. If a server is already
  // listening on port 3000 (e.g. `npm run dev`), it is reused instead.
  webServer: {
    command: "npm run build && npm run start",
    url: "http://localhost:3000/api/v1/health",
    reuseExistingServer: true,
    timeout: 240_000,
    // The production configuration check (https APP_URL, SMTP, ...) doesn't apply to a test server.
    env: { SKIP_CONFIG_CHECK: "1" },
  },
});
