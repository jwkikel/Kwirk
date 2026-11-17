import { MAX_UPLOAD_BYTES } from "@/editor/limits";
import { enforceLimit, readUpload, withApi } from "@/lib/api";
import { imageUrl, saveImage } from "@/modules/images/service";
import { projectLimiters } from "@/modules/projects/limits";

// Upload a source image. The bytes are validated and re-encoded; the claimed type is ignored.
export const POST = withApi({ role: "user" }, async ({ req, actor }) => {
  await enforceLimit(projectLimiters.upload, actor.id!);
  const bytes = await readUpload(req, MAX_UPLOAD_BYTES);
  const image = await saveImage(actor.id!, bytes);
  return Response.json(
    { image: { id: image.id, url: imageUrl(image.id), width: image.width, height: image.height } },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
});
