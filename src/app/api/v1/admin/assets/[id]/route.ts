import { parseBody, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { updateAsset } from "@/modules/admin/assets";
import { assetPatchSchema } from "@/modules/admin/validation";

export const PATCH = withApi<{ id: string }>({ role: "admin" }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  return { asset: await updateAsset(actor.id!, id, await parseBody(req, assetPatchSchema)) };
});
