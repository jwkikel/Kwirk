import { clientIp, enforceLimit, parseBody, withApi } from "@/lib/api";
import { setSessionCookie } from "@/modules/auth/current";
import { limiters } from "@/modules/auth/limits";
import { loginUser } from "@/modules/auth/service";
import { loginSchema } from "@/modules/auth/validation";

export const POST = withApi({ role: "guest" }, async ({ req }) => {
  const body = await parseBody(req, loginSchema);
  const ip = clientIp(req);
  const accountKey = `${ip}|${body.email}`;
  await enforceLimit(limiters.loginPerIp, ip);
  await enforceLimit(limiters.loginPerAccount, accountKey);

  const { user, session } = await loginUser(body.email, body.password);
  await limiters.loginPerAccount.reset(accountKey); // a correct password clears the guess counter
  await setSessionCookie(session.token, session.expiresAt);
  return { user };
});
