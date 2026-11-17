import { queryOf, validateFields, withApi } from "@/lib/api";
import { listQueue } from "@/modules/moderation/service";
import { queueQuerySchema } from "@/modules/moderation/validation";

export const GET = withApi({ role: "moderator" }, async ({ req, actor }) =>
  listQueue(actor.id!, validateFields(queueQuerySchema, queryOf(req))),
);
