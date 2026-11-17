import { z } from "zod";
import { queryOf, validateFields, withApi } from "@/lib/api";
import { listMySubmissions } from "@/modules/gallery/submissions";

const querySchema = z.object({
  status: z.enum(["pending", "approved", "rejected", "withdrawn", "unpublished"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
});

export const GET = withApi({ role: "user" }, async ({ req, actor }) => {
  const query = validateFields(querySchema, queryOf(req));
  return listMySubmissions(actor.id!, query);
});
