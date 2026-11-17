import { queryOf, validateFields, withApi } from "@/lib/api";
import { listUsers } from "@/modules/admin/users";
import { userQuerySchema } from "@/modules/admin/validation";

export const GET = withApi({ role: "admin" }, async ({ req }) => listUsers(validateFields(userQuerySchema, queryOf(req))));
