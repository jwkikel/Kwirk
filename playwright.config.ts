import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: "list",
  globalTeardown: "./e2e/global-teardown.ts",
  use: { trace: "retain-on-failure" },
  projects: [
    // Everything except the development-mode checks runs against a production build.
    {
      name: "chromium",
      testIgnore: /\.dev\.spec\.ts$/,
      use: { browserName: "chromium", baseURL: "http://localhost:3000" },
    },
    // A few things only go wrong under `next dev`, which people use locally: React runs effects
    // twice in development, and the dev server has its own rules about hosts. Those are checked
    // here, against a real dev server.
    {
      name: "dev",
      testMatch: /\.dev\.spec\.ts$/,
      timeout: 90_000,
      expect: { timeout: 20_000 },
      use: { browserName: "chromium", baseURL: "http://localhost:3100" },
    },
  ],
  webServer: [
    // Tests run against a production build: the dev server compiles each route on first request,
    // which made timing-sensitive tests flaky under parallel workers. If a server is already
    // listening on port 3000 (e.g. `npm run dev`), it is reused instead.
    {
      command: "npm run build && npm run start",
      url: "http://localhost:3000/api/v1/health",
      reuseExistingServer: true,
      timeout: 240_000,
      // The production configuration check (https APP_URL, SMTP, ...) doesn't apply to a test server.
      env: { SKIP_CONFIG_CHECK: "1" },
    },
    {
      command: "npm run dev -- -p 3100",
      url: "http://localhost:3100/api/v1/health",
      reuseExistingServer: true,
      timeout: 120_000,
      env: { NEXT_DIST_DIR: ".next-dev-e2e" },
    },
  ],
});
