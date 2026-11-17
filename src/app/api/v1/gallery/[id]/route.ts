import { withApi } from "@/lib/api";
import { HttpError } from "@/lib/authz";
import { assertUuid } from "@/lib/ids";
import { getGalleryItem } from "@/modules/gallery/public";

// 404 for anything that is not approved, exactly as for an id that does not exist.
export const GET = withApi<{ id: string }>({ role: "guest" }, async ({ params }) => {
  const item = await getGalleryItem(assertUuid(params.id));
  if (!item) throw new HttpError(404, "not_found");
  return { item };
});
