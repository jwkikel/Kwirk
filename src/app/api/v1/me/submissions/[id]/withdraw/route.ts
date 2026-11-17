import { withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { withdrawSubmission } from "@/modules/gallery/submissions";

// Allowed for suspended users too: it only takes the user's own work out of the review queue.
export const POST = withApi<{ id: string }>({ role: "user", write: false }, async ({ actor, params }) => ({
  submission: await withdrawSubmission(actor.id!, assertUuid(params.id)),
}));
