import { z } from "zod";
import { queryOf, validateFields, withApi } from "@/lib/api";
import { listTags } from "@/modules/gallery/public";

const querySchema = z.object({ q: z.string().max(60).optional() });

// Tag autocomplete. Only tags used on approved work are ever returned.
export const GET = withApi({ role: "guest" }, async ({ req }) => {
  const { q } = validateFields(querySchema, queryOf(req));
  return { items: await listTags(q ?? "") };
});
