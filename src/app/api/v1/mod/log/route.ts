import { queryOf, validateFields, withApi } from "@/lib/api";
import { listLog } from "@/modules/moderation/service";
import { logQuerySchema } from "@/modules/moderation/validation";

export const GET = withApi({ role: "moderator" }, async ({ req }) =>
  listLog(validateFields(logQuerySchema, queryOf(req))),
);
