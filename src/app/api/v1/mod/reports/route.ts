import { queryOf, validateFields, withApi } from "@/lib/api";
import { listReports } from "@/modules/moderation/reports";
import { reportQueueQuerySchema } from "@/modules/moderation/validation";

export const GET = withApi({ role: "moderator" }, async ({ req }) =>
  listReports(validateFields(reportQueueQuerySchema, queryOf(req))),
);
