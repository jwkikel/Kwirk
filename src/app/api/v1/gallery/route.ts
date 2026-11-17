import { z } from "zod";
import { queryOf, validateFields, withApi } from "@/lib/api";
import { listGallery } from "@/modules/gallery/public";
import { gallerySortSchema } from "@/modules/gallery/validation";

const querySchema = z.object({
  sort: gallerySortSchema.optional(),
  tag: z.string().max(60).optional(),
  author: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  cursor: z.string().max(500).optional(),
});

// The public gallery: approved submissions only. Open to everyone, including guests.
export const GET = withApi({ role: "guest" }, async ({ req }) => {
  const q = validateFields(querySchema, queryOf(req));
  return listGallery({ sort: q.sort, tag: q.tag, authorId: q.author, limit: q.limit, cursor: q.cursor });
});
