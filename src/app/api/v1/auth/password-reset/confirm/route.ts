import { clientIp, enforceLimit, parseBody, withApi } from "@/lib/api";
import { limiters } from "@/modules/auth/limits";
import { confirmPasswordReset } from "@/modules/auth/service";
import { resetConfirmSchema } from "@/modules/auth/validation";

export const POST = withApi({ role: "guest" }, async ({ req }) => {
  await enforceLimit(limiters.resetConfirm, clientIp(req));
  const { token, newPassword } = await parseBody(req, resetConfirmSchema);
  await confirmPasswordReset(token, newPassword);
  return { ok: true };
});
