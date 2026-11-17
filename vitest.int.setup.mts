import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { TEST_DB_NAME, adminUrl, testUrl } from "./vitest.int.urls.mts";

// Runs once before the integration suite: ensure the dedicated test database exists and is
// migrated. Integration tests never touch the development database.
export default async function setup() {
  const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
  try {
    const found = await admin`SELECT 1 FROM pg_database WHERE datname = ${TEST_DB_NAME}`;
    if (found.length === 0) await admin.unsafe(`CREATE DATABASE ${TEST_DB_NAME}`);
  } finally {
    await admin.end();
  }

  const client = postgres(testUrl, { max: 1, onnotice: () => undefined });
  try {
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
  } finally {
    await client.end();
  }
}
