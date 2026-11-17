import { enforceLimit, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { socialLimiters } from "@/modules/social/limits";
import { likeSubmission, unlikeSubmission } from "@/modules/social/service";

// Both are idempotent. Anything not publicly visible is a 404, exactly as on the item page.
export const PUT = withApi<{ id: string }>({ role: "user", verified: true }, async ({ actor, params }) => {
  const id = assertUuid(params.id);
  await enforceLimit(socialLimiters.like, actor.id!);
  return likeSubmission(actor.id!, id);
});

export const DELETE = withApi<{ id: string }>({ role: "user" }, async ({ actor, params }) => {
  const id = assertUuid(params.id);
  await enforceLimit(socialLimiters.like, actor.id!);
  return unlikeSubmission(actor.id!, id);
});
