import { queryOf, validateFields, withApi } from "@/lib/api";
import { listAllAssets } from "@/modules/admin/assets";
import { assetQuerySchema } from "@/modules/admin/validation";

export const GET = withApi({ role: "admin" }, async ({ req }) => ({
  items: await listAllAssets(validateFields(assetQuerySchema, queryOf(req))),
}));
