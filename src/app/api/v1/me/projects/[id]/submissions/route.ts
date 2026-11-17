import { MAX_UPLOAD_BYTES } from "@/editor/limits";
import { enforceLimit, readMultipart, validateFields, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { createSubmission } from "@/modules/gallery/submissions";
import { decodeSubmissionFields, submissionFieldsSchema } from "@/modules/gallery/validation";
import { projectLimiters } from "@/modules/projects/limits";

// Submit a project to the gallery. Multipart: `file` is the rendered image (this is exactly what
// moderators review and what is published); `title`, `description`, `tags` (JSON array) and
// `guidelinesAccepted` ("true") are text fields.
export const POST = withApi<{ id: string }>({ role: "user", verified: true }, async ({ req, actor, params }) => {
  const projectId = assertUuid(params.id);
  await enforceLimit(projectLimiters.submit, actor.id!);

  const { file, fields } = await readMultipart(req, MAX_UPLOAD_BYTES);
  const { title, description, tags } = validateFields(submissionFieldsSchema, decodeSubmissionFields(fields));

  const submission = await createSubmission(actor.id!, projectId, { title, description, tags }, file);
  return Response.json({ submission }, { status: 201, headers: { "Cache-Control": "no-store" } });
});
