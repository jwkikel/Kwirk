import { parseBody, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { actionReport } from "@/modules/moderation/reports";
import { actionReportSchema } from "@/modules/moderation/validation";

export const POST = withApi<{ id: string }>({ role: "moderator" }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  const { effect, reason } = await parseBody(req, actionReportSchema);
  return actionReport(actor.id!, id, effect, reason);
});
