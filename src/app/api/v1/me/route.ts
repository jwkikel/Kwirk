import { noContent, parseBody, withApi } from "@/lib/api";
import { clearSessionCookie } from "@/modules/auth/current";
import { deleteAccount, updateProfile } from "@/modules/auth/service";
import { deleteMeSchema, patchMeSchema } from "@/modules/auth/validation";

export const GET = withApi({ role: "user" }, async ({ actor }) => ({ user: actor.user }));

export const PATCH = withApi({ role: "user" }, async ({ req, actor }) => {
  const body = await parseBody(req, patchMeSchema);
  return { user: await updateProfile(actor.id!, body) };
});

// Suspended users may still delete their account.
export const DELETE = withApi({ role: "user", write: false }, async ({ req, actor }) => {
  const { password } = await parseBody(req, deleteMeSchema);
  await deleteAccount(actor.id!, password);
  await clearSessionCookie();
  return noContent();
});
