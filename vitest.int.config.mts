import { defineConfig } from "vitest/config";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { testUrl } from "./vitest.int.urls.mts";

// Integration tests: need Postgres running (npm run services:up). They use a separate
// `megaflair_test` database, created and migrated automatically.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["src/**/*.int.test.ts"],
    testTimeout: 30_000,
    globalSetup: ["./vitest.int.setup.mts"],
    env: {
      DATABASE_URL: testUrl,
      // Image files from integration tests go to a throwaway directory, never the dev store.
      IMAGE_STORAGE_DIR: path.join(os.tmpdir(), "megaflair-int-images"),
    },
    fileParallelism: false, // files share one database
  },
});
