import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { assets, moderationActions } from "@/db/schema";
import { BUILTIN_EFFECTS, BUILTIN_STAMPS } from "@/editor/builtin-assets";
import { HttpError } from "@/lib/authz";

// The stamp and effect catalogue. The built-in stamps and effects live in code (so the guest
// editor works with no server), and are mirrored here with the same ids so an admin can retire
// one (deactivate, never delete) without breaking projects that already use it.

export interface AssetRow {
  id: string;
  kind: "stamp" | "effect" | "frame";
  name: string;
  category: string;
  active: boolean;
  builtin: boolean;
}

const BUILTIN_IDS = new Set([...BUILTIN_STAMPS, ...BUILTIN_EFFECTS].map((a) => a.id));

/** Insert any missing built-in rows (never touches existing ones, so admin edits survive). */
export async function ensureBuiltinAssets(): Promise<void> {
  const rows = [
    ...BUILTIN_STAMPS.map((s) => ({ id: s.id, kind: "stamp" as const, name: s.name, category: "Emoji" })),
    ...BUILTIN_EFFECTS.map((e) => ({
      id: e.id,
      kind: "effect" as const,
      name: e.label,
      category: "Filters",
      paramsSchema: e.params,
    })),
  ];
  await db.insert(assets).values(rows).onConflictDoNothing();
}

const COLUMNS = {
  id: assets.id,
  kind: assets.kind,
  name: assets.name,
  category: assets.category,
  active: assets.active,
};

const toRow = (r: { id: string; kind: AssetRow["kind"]; name: string; category: string; active: boolean }): AssetRow => ({
  ...r,
  builtin: BUILTIN_IDS.has(r.id),
});

/** Public catalogue: active assets only. */
export async function listActiveAssets(filter: { kind?: AssetRow["kind"]; category?: string } = {}): Promise<Omit<AssetRow, "builtin" | "active">[]> {
  await ensureBuiltinAssets();
  const rows = await db
    .select({ id: assets.id, kind: assets.kind, name: assets.name, category: assets.category })
    .from(assets)
    .where(
      and(
        eq(assets.active, true),
        filter.kind ? eq(assets.kind, filter.kind) : undefined,
        filter.category ? sql`lower(${assets.category}) = ${filter.category.toLowerCase()}` : undefined,
      ),
    )
    .orderBy(asc(assets.kind), asc(assets.name));
  return rows;
}

/** Admin view: everything, including retired assets. */
export async function listAllAssets(filter: { kind?: AssetRow["kind"]; category?: string } = {}): Promise<AssetRow[]> {
  await ensureBuiltinAssets();
  const rows = await db
    .select(COLUMNS)
    .from(assets)
    .where(
      and(
        filter.kind ? eq(assets.kind, filter.kind) : undefined,
        filter.category ? sql`lower(${assets.category}) = ${filter.category.toLowerCase()}` : undefined,
      ),
    )
    .orderBy(asc(assets.kind), asc(assets.name));
  return rows.map(toRow);
}

/** Rename, recategorise, or (de)activate an asset. Assets are never deleted. */
export async function updateAsset(
  actorId: string,
  id: string,
  patch: { name?: string; category?: string; active?: boolean },
): Promise<AssetRow> {
  try {
    return await db.transaction(async (tx) => {
      const [before] = await tx.select(COLUMNS).from(assets).where(eq(assets.id, id)).for("update");
      if (!before) throw new HttpError(404, "not_found", "Asset not found.");

      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const key of ["name", "category", "active"] as const) {
        const next = patch[key];
        if (next !== undefined && next !== before[key]) changes[key] = { from: before[key], to: next };
      }
      if (Object.keys(changes).length === 0) return toRow(before); // nothing changed, nothing recorded

      const [after] = await tx
        .update(assets)
        .set({
          ...(patch.name !== undefined && { name: patch.name }),
          ...(patch.category !== undefined && { category: patch.category }),
          ...(patch.active !== undefined && { active: patch.active }),
        })
        .where(eq(assets.id, id))
        .returning(COLUMNS);
      await tx.insert(moderationActions).values({
        actorId,
        action: "asset_update",
        targetType: "asset",
        targetId: id,
        reason: null,
        beforeAfter: changes,
      });
      return toRow(after!);
    });
  } catch (e) {
    const pg = ((e as { cause?: unknown })?.cause ?? e) as { code?: string; constraint_name?: string };
    if (pg?.code === "23505" && pg.constraint_name === "assets_kind_name_uniq") {
      throw new HttpError(409, "name_taken", "Another asset of that kind already has that name.");
    }
    throw e;
  }
}
