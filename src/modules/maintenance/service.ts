import { and, isNotNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { emailVerificationTokens, passwordResetTokens, sessions } from "@/db/schema";
import { eraseUserContent } from "@/modules/auth/erase";
import { deleteFiles, pruneOrphanImages } from "@/modules/images/service";

// Housekeeping that must run periodically. It is triggered from outside (a scheduler calling the
// protected endpoint) so it works the same on one server or many; a database advisory lock keeps
// overlapping runs from doing the work twice.

export interface MaintenanceResult {
  skipped: boolean;
  /** Deleted accounts that still had content, which was erased. */
  erasedLeftovers: number;
  orphanImages: number;
  expiredSessions: number;
  spentTokens: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export async function runMaintenance(now: Date = new Date()): Promise<MaintenanceResult> {
  return db.transaction(async (tx) => {
    // Transaction-scoped: released automatically when this finishes, even if it crashes.
    const rows = await tx.execute<{ got: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext('megaflair:maintenance')) as got`);
    if (!rows[0]?.got) return { skipped: true, erasedLeftovers: 0, orphanImages: 0, expiredSessions: 0, spentTokens: 0 };

    // Uploads never attached to anything (a tab closed mid-save), older than a day.
    const orphanImages = await pruneOrphanImages(DAY_MS);

    // Sessions past their expiry.
    const expired = await db.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id });

    // Reset and verification tokens that are used up or expired, once a day has passed (kept briefly
    // so a support question about "my link didn't work" can still be answered from the data).
    const cutoff = new Date(now.getTime() - DAY_MS);
    const resets = await db
      .delete(passwordResetTokens)
      .where(or(and(isNotNull(passwordResetTokens.usedAt), lt(passwordResetTokens.usedAt, cutoff)), lt(passwordResetTokens.expiresAt, cutoff)))
      .returning({ id: passwordResetTokens.id });
    const verifications = await db
      .delete(emailVerificationTokens)
      .where(or(and(isNotNull(emailVerificationTokens.usedAt), lt(emailVerificationTokens.usedAt, cutoff)), lt(emailVerificationTokens.expiresAt, cutoff)))
      .returning({ id: emailVerificationTokens.id });

    // Content created by an in-flight request while its owner was deleting their account. The
    // deletion itself erases everything it can see, so this is a rare safety net.
    const leftovers = await tx.execute<{ id: string }>(sql`
      select u.id from users u
      where u.deleted_at is not null and (
        exists (select 1 from projects where owner_id = u.id) or
        exists (select 1 from submissions where author_id = u.id) or
        exists (select 1 from comments where author_id = u.id) or
        exists (select 1 from likes where user_id = u.id) or
        exists (select 1 from stored_images where owner_id = u.id))
      limit 50`);
    for (const { id } of leftovers) {
      const keys = await db.transaction((inner) => eraseUserContent(inner, id));
      await deleteFiles(keys);
    }

    return {
      skipped: false,
      erasedLeftovers: leftovers.length,
      orphanImages,
      expiredSessions: expired.length,
      spentTokens: resets.length + verifications.length,
    };
  });
}
