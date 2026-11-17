import { withApi } from "@/lib/api";
import { HttpError } from "@/lib/authz";
import { assertUuid } from "@/lib/ids";
import { getAuthorProfile } from "@/modules/gallery/public";

// Only people with approved work have a public profile; everyone else is a plain 404.
export const GET = withApi<{ id: string }>({ role: "guest" }, async ({ params }) => {
  const profile = await getAuthorProfile(assertUuid(params.id));
  if (!profile) throw new HttpError(404, "not_found");
  return { profile };
});
