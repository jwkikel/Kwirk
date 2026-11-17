import { clientIp, enforceLimit, parseBody, withApi } from "@/lib/api";
import { setSessionCookie } from "@/modules/auth/current";
import { limiters } from "@/modules/auth/limits";
import { registerUser } from "@/modules/auth/service";
import { registerSchema } from "@/modules/auth/validation";
import { sendVerificationEmail } from "@/modules/auth/verification";

export const POST = withApi({ role: "guest" }, async ({ req }) => {
  await enforceLimit(limiters.register, clientIp(req));
  const body = await parseBody(req, registerSchema);
  const { user, session } = await registerUser(body);
  await setSessionCookie(session.token, session.expiresAt);
  try {
    await sendVerificationEmail(user.id);
  } catch {
    // Already logged. The account exists either way, and the banner offers a resend.
  }
  return Response.json({ user }, { status: 201, headers: { "Cache-Control": "no-store" } });
});
