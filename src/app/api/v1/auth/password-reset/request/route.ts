import { clientIp, enforceLimit, parseBody, withApi } from "@/lib/api";
import { limiters } from "@/modules/auth/limits";
import { requestPasswordReset } from "@/modules/auth/service";
import { resetRequestSchema } from "@/modules/auth/validation";

// Always 202, whether or not the email is registered.
export const POST = withApi({ role: "guest" }, async ({ req }) => {
  await enforceLimit(limiters.resetRequest, clientIp(req));
  const { email } = await parseBody(req, resetRequestSchema);
  await requestPasswordReset(email);
  return Response.json({ ok: true }, { status: 202, headers: { "Cache-Control": "no-store" } });
});
