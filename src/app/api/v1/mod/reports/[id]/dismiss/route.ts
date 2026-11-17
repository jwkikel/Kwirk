import { parseBody, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { dismissReport } from "@/modules/moderation/reports";
import { optionalReasonSchema } from "@/modules/moderation/validation";

export const POST = withApi<{ id: string }>({ role: "moderator" }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  // An empty body is fine: dismissing needs no explanation.
  const text = await req.clone().text();
  const { reason } = text.trim() === "" ? { reason: null } : await parseBody(req, optionalReasonSchema);
  return dismissReport(actor.id!, id, reason);
});
