import { z } from "zod";
import { queryOf, validateFields, withApi } from "@/lib/api";
import { HttpError } from "@/lib/authz";
import { assertUuid } from "@/lib/ids";
import { getAuthorProfile, listGallery } from "@/modules/gallery/public";
import { gallerySortSchema } from "@/modules/gallery/validation";

const querySchema = z.object({
  sort: gallerySortSchema.optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  cursor: z.string().max(500).optional(),
});

export const GET = withApi<{ id: string }>({ role: "guest" }, async ({ req, params }) => {
  const id = assertUuid(params.id);
  if (!(await getAuthorProfile(id))) throw new HttpError(404, "not_found"); // no profile, no listing
  const q = validateFields(querySchema, queryOf(req));
  return listGallery({ ...q, authorId: id });
});
