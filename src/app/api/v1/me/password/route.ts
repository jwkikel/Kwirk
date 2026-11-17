import { parseBody, withApi } from "@/lib/api";
import { changePassword } from "@/modules/auth/service";
import { changePasswordSchema } from "@/modules/auth/validation";

// Suspended users may still change their password.
export const POST = withApi({ role: "user", write: false }, async ({ req, actor }) => {
  const { currentPassword, newPassword } = await parseBody(req, changePasswordSchema);
  await changePassword(actor.id!, actor.sessionId!, currentPassword, newPassword);
  return { ok: true };
});
