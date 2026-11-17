import { withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { decide } from "@/modules/moderation/service";

export const POST = withApi<{ id: string }>({ role: "moderator" }, async ({ actor, params }) =>
  decide(actor.id!, assertUuid(params.id), "approve", null),
);
