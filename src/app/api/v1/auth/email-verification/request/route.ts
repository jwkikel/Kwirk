import { enforceLimit, withApi } from "@/lib/api";
import { limiters } from "@/modules/auth/limits";
import { sendVerificationEmail } from "@/modules/auth/verification";

// Signed-in users ask for a (new) link. Allowed while suspended: it only concerns their own account.
export const POST = withApi({ role: "user", write: false }, async ({ actor }) => {
  if (actor.emailVerified) return { verified: true, sent: false };
  await enforceLimit(limiters.verifyRequest, actor.id!);
  const sent = await sendVerificationEmail(actor.id!);
  return { verified: !sent, sent };
});
