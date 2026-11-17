import { queryOf, validateFields, withApi } from "@/lib/api";
import { listAudit } from "@/modules/admin/audit";
import { auditQuerySchema } from "@/modules/admin/validation";

export const GET = withApi({ role: "admin" }, async ({ req }) => listAudit(validateFields(auditQuerySchema, queryOf(req))));
