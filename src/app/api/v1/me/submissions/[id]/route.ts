import { withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { getMySubmission } from "@/modules/gallery/submissions";

// The author's view of one submission in any status (the private preview).
export const GET = withApi<{ id: string }>({ role: "user" }, async ({ actor, params }) => ({
  submission: await getMySubmission(actor.id!, assertUuid(params.id)),
}));
