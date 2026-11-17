import { rm } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

// Runs once after every worker has finished. Per-test cleanup removes tracked users; this sweeps
// up any `e2e-` accounts (and their projects, images, and image files) that a crashed or
// timed-out test failed to track. It is safe only here, not per test, because deleting by
// pattern would remove another worker's in-flight users.
export default async function globalTeardown() {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    // rely on the existing environment
  }
  const sql = postgres(process.env.DATABASE_URL ?? "postgres://megaflair:megaflair@localhost:5432/megaflair", {
    max: 1,
    onnotice: () => undefined,
  });
  try {
    // Test-only catalogue rows (and the audit entries about them) that a crashed test left behind.
    await sql`DELETE FROM moderation_actions WHERE target_id IN (SELECT id FROM assets WHERE name LIKE 'e2e-%')`;
    await sql`DELETE FROM assets WHERE name LIKE 'e2e-%'`;

    const users = await sql`SELECT id FROM users WHERE email LIKE 'e2e-%@example.test'`;
    const ids = users.map((u) => u.id as string);
    if (ids.length === 0) return;

    const owned = await sql`SELECT storage_key FROM stored_images WHERE owner_id = ANY(${ids}::uuid[])`;
    const subs = sql`SELECT id FROM submissions WHERE author_id = ANY(${ids}::uuid[])`;
    const cmts = sql`SELECT id FROM comments WHERE author_id = ANY(${ids}::uuid[]) OR submission_id IN (${subs})`;
    const reps = sql`SELECT id FROM reports WHERE reporter_id = ANY(${ids}::uuid[])
                     OR submission_id IN (${subs}) OR comment_id IN (${cmts})`;
    await sql`DELETE FROM moderation_actions WHERE actor_id = ANY(${ids}::uuid[]) OR target_id = ANY(${ids}::uuid[])
              OR report_id IN (${reps}) OR target_id IN (${subs}) OR target_id IN (${cmts}) OR target_id IN (${reps})`;
    await sql`DELETE FROM reports WHERE id IN (${reps})`;
    await sql`UPDATE comments SET removed_by = NULL WHERE removed_by = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM comments WHERE id IN (${cmts})`;
    await sql`DELETE FROM likes WHERE user_id = ANY(${ids}::uuid[]) OR submission_id IN (${subs})`;
    await sql`DELETE FROM submissions WHERE author_id = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM projects WHERE owner_id = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM stored_images WHERE owner_id = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM suspensions WHERE user_id = ANY(${ids}::uuid[]) OR imposed_by = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM users WHERE id = ANY(${ids}::uuid[])`;
    await sql`DELETE FROM tags t WHERE t.name LIKE 'e2e-%'
              AND NOT EXISTS (SELECT 1 FROM submission_tags st WHERE st.tag_id = t.id)`;

    const dir = process.env.IMAGE_STORAGE_DIR ?? ".data/images";
    await Promise.all(owned.map((r) => rm(path.join(dir, r.storage_key as string), { force: true })));
  } finally {
    await sql.end();
  }
}
