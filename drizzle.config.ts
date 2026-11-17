import { defineConfig } from "drizzle-kit";

// drizzle-kit does not load .env files itself; Next.js does, but this CLI runs outside it.
try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: fall back to whatever is already in the environment.
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
