import { enforceLimit, withApi } from "@/lib/api";
import { limiters } from "@/modules/auth/limits";
import { sendVerificationEmail } from "@/modules/auth/verification";

// Signed-in users ask for a (new) link. Allowed while suspended: it only concerns their own account.
// On a development server with no SMTP configured the response also carries `devLink`, because the
// "email" only goes to the server console.
export const POST = withApi({ role: "user", write: false }, async ({ actor }) => {
  if (actor.emailVerified) return { verified: true, sent: false };
  await enforceLimit(limiters.verifyRequest, actor.id!);
  const result = await sendVerificationEmail(actor.id!);
  return { verified: !result.sent, sent: result.sent, ...(result.devLink && { devLink: result.devLink }) };
});
