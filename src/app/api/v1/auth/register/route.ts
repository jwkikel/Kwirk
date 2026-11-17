import { clientIp, enforceLimit, parseBody, withApi } from "@/lib/api";
import { setSessionCookie } from "@/modules/auth/current";
import { limiters } from "@/modules/auth/limits";
import { registerUser } from "@/modules/auth/service";
import { registerSchema } from "@/modules/auth/validation";

export const POST = withApi({ role: "guest" }, async ({ req }) => {
  enforceLimit(limiters.register, clientIp(req));
  const body = await parseBody(req, registerSchema);
  const { user, session } = await registerUser(body);
  await setSessionCookie(session.token, session.expiresAt);
  return Response.json({ user }, { status: 201, headers: { "Cache-Control": "no-store" } });
});
