import { parseBody, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { setRole } from "@/modules/admin/users";
import { roleBodySchema } from "@/modules/admin/validation";

export const PUT = withApi<{ id: string }>({ role: "admin" }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  const { role, reason } = await parseBody(req, roleBodySchema);
  return { user: await setRole(actor.id!, id, role, reason) };
});
