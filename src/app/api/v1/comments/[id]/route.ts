import { withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { deleteOwnComment } from "@/modules/social/service";

// Allowed for suspended users too: it only removes their own words.
export const DELETE = withApi<{ id: string }>({ role: "user", write: false }, async ({ actor, params }) =>
  deleteOwnComment(actor.id!, assertUuid(params.id)),
);
