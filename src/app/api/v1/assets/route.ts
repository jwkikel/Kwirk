import { queryOf, validateFields, withApi } from "@/lib/api";
import { listActiveAssets } from "@/modules/admin/assets";
import { assetQuerySchema } from "@/modules/admin/validation";

// Public and lightly cached: the catalogue changes rarely, and the guest editor reads it on load.
export const GET = withApi({ role: "guest" }, async ({ req }) => {
  const items = await listActiveAssets(validateFields(assetQuerySchema, queryOf(req)));
  return Response.json({ items }, { headers: { "Cache-Control": "public, max-age=60" } });
});
