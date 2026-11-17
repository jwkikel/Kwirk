import { and, count, desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { moderationActions, users } from "@/db/schema";

export interface AuditEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  /** Display name when the target is a user, to make the log readable. */
  targetLabel: string | null;
  reason: string | null;
  beforeAfter: unknown;
  at: Date;
  actor: { id: string; displayName: string };
}

/** The full audit trail (moderation and admin actions), newest first. Read-only. */
export async function listAudit(
  options: { actor?: string; action?: string; target?: string; limit?: number; offset?: number } = {},
): Promise<{ items: AuditEntry[]; total: number }> {
  const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  const where = and(
    options.actor ? eq(moderationActions.actorId, options.actor) : undefined,
    options.action ? eq(moderationActions.action, options.action as (typeof moderationActions.action.enumValues)[number]) : undefined,
    options.target ? eq(moderationActions.targetId, options.target) : undefined,
  );

  const targetUser = alias(users, "target_user");
  const [totalRow] = await db.select({ n: count() }).from(moderationActions).where(where);
  const rows = await db
    .select({
      id: moderationActions.id,
      action: moderationActions.action,
      targetType: moderationActions.targetType,
      targetId: moderationActions.targetId,
      reason: moderationActions.reason,
      beforeAfter: moderationActions.beforeAfter,
      at: moderationActions.createdAt,
      actorId: users.id,
      actorName: users.displayName,
      targetLabel: targetUser.displayName,
    })
    .from(moderationActions)
    .innerJoin(users, eq(users.id, moderationActions.actorId))
    .leftJoin(targetUser, and(eq(targetUser.id, moderationActions.targetId), eq(moderationActions.targetType, "user")))
    .where(where)
    .orderBy(desc(moderationActions.createdAt), desc(moderationActions.id))
    .limit(limit)
    .offset(Math.max(0, options.offset ?? 0));

  return {
    items: rows.map((r) => ({
      id: r.id,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      targetLabel: r.targetLabel,
      reason: r.reason,
      beforeAfter: r.beforeAfter,
      at: r.at,
      actor: { id: r.actorId, displayName: r.actorName },
    })),
    total: totalRow?.n ?? 0,
  };
}
