import { withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { liftSuspension } from "@/modules/admin/users";

export const DELETE = withApi<{ id: string; sid: string }>({ role: "admin" }, async ({ actor, params }) => ({
  user: await liftSuspension(actor.id!, assertUuid(params.id), assertUuid(params.sid)),
}));
