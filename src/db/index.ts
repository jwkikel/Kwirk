import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

type Db = ReturnType<typeof drizzle<typeof schema>>;

// Reuse the client across hot reloads in development.
const globalForDb = globalThis as unknown as { pg?: ReturnType<typeof postgres> };

function create(): Db {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (see .env.example)");
  const client = globalForDb.pg ?? postgres(url);
  if (process.env.NODE_ENV !== "production") globalForDb.pg = client;
  return drizzle(client, { schema });
}

let instance: Db | undefined;
const get = (): Db => (instance ??= create());

/**
 * The database handle. It connects on first use rather than when this file is imported, so
 * `next build` (which imports every route to analyse it) works in an environment, such as a
 * Docker build, that has no database or DATABASE_URL.
 */
export const db: Db = new Proxy({} as Db, {
  get: (_target, prop) => Reflect.get(get(), prop),
  has: (_target, prop) => Reflect.has(get(), prop),
});
export { schema };
