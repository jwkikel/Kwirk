import { withApi } from "@/lib/api";
import { HttpError } from "@/lib/authz";
import { assertUuid } from "@/lib/ids";
import { getImageForActor } from "@/modules/images/service";

// Serves image bytes with an access check. Images that the caller may not see are a plain 404,
// the same as images that do not exist.
export const GET = withApi<{ id: string }>({ role: "guest" }, async ({ actor, params }) => {
  const access = await getImageForActor(actor, assertUuid(params.id));
  if (!access) throw new HttpError(404, "not_found");

  return new Response(new Uint8Array(access.data), {
    headers: {
      "Content-Type": access.image.mimeType,
      "Content-Length": String(access.data.length),
      // Content never changes for a given id (edits create new images), so it can be cached hard.
      "Cache-Control":
        access.visibility === "public" ? "public, max-age=3600" : "private, max-age=86400, immutable",
      // Defence in depth: never let a browser sniff these into HTML or run anything from them.
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": "inline",
    },
  });
});
