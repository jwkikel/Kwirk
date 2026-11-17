import { parseBody, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { suspendUser } from "@/modules/admin/users";
import { suspendBodySchema } from "@/modules/admin/validation";

export const POST = withApi<{ id: string }>({ role: "admin" }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  const input = await parseBody(req, suspendBodySchema);
  const user = await suspendUser(actor.id!, id, input);
  return Response.json({ user }, { status: 201, headers: { "Cache-Control": "no-store" } });
});
