import { enforceLimit, readUpload, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { projectLimiters } from "@/modules/projects/limits";
import { setThumbnail } from "@/modules/projects/service";

const MAX_THUMBNAIL_BYTES = 1024 * 1024;

export const PUT = withApi<{ id: string }>({ role: "user" }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  await enforceLimit(projectLimiters.upload, actor.id!);
  const bytes = await readUpload(req, MAX_THUMBNAIL_BYTES);
  return { project: await setThumbnail(actor.id!, id, bytes) };
});
