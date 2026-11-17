import { parseBody, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { removeCommentAsModerator } from "@/modules/moderation/reports";
import { reasonBodySchema } from "@/modules/moderation/validation";

export const POST = withApi<{ id: string }>({ role: "moderator" }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  const { reason } = await parseBody(req, reasonBodySchema);
  return removeCommentAsModerator(actor.id!, id, reason);
});
