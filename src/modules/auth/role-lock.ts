import { sql } from "drizzle-orm";
import type { db } from "@/db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Serialises everything that can reduce the number of admins (demoting one, deleting one). Without
 * it, two admins demoting each other at the same moment would each see "another admin exists" and
 * both succeed, leaving none. Held until the transaction ends.
 */
export async function lockAdminChanges(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('megaflair:admin-changes'))`);
}

/** Active (not deleted) admins other than `exceptUserId`. */
export async function otherAdminCount(tx: Tx, exceptUserId: string): Promise<number> {
  const rows = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n from users where role = 'admin' and deleted_at is null and id <> ${exceptUserId}`,
  );
  return Number(rows[0]?.n ?? 0);
}
