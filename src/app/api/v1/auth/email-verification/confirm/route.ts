import { z } from "zod";
import { clientIp, enforceLimit, parseBody, withApi } from "@/lib/api";
import { limiters } from "@/modules/auth/limits";
import { looksLikeToken } from "@/modules/auth/tokens";
import { confirmEmail } from "@/modules/auth/verification";

const schema = z.object({
  token: z.string().refine(looksLikeToken, "This confirmation link is invalid or has expired."),
});

// Public on purpose: the token is the credential, and people often open the link in a browser
// where they aren't signed in. It confirms the address; it does not sign anyone in.
export const POST = withApi({ role: "guest" }, async ({ req }) => {
  await enforceLimit(limiters.verifyConfirm, clientIp(req));
  const { token } = await parseBody(req, schema);
  await confirmEmail(token);
  return { verified: true };
});
