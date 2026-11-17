import { noContent, withApi } from "@/lib/api";
import { clearSessionCookie, getSessionToken } from "@/modules/auth/current";
import { revokeSessionByToken } from "@/modules/auth/sessions";

// Idempotent and open to everyone, including suspended users and people already signed out.
export const POST = withApi({ role: "guest", write: false }, async () => {
  const token = await getSessionToken();
  if (token) await revokeSessionByToken(token);
  await clearSessionCookie();
  return noContent();
});
