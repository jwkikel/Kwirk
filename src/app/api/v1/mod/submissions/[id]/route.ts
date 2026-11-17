import { withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { getReviewDetail, nextPending } from "@/modules/moderation/service";

export const GET = withApi<{ id: string }>({ role: "moderator" }, async ({ actor, params }) => {
  const id = assertUuid(params.id);
  return { submission: await getReviewDetail(actor.id!, id), next: await nextPending(actor.id!, id) };
});
