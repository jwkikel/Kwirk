import { ApiError, enforceLimit, noContent, parseBody, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { projectLimiters } from "@/modules/projects/limits";
import { deleteProject, getProject, renameProject, updateProject } from "@/modules/projects/service";
import {
  MAX_DOCUMENT_BODY_BYTES,
  parseIfMatch,
  renameProjectSchema,
  updateProjectSchema,
} from "@/modules/projects/validation";

type Params = { id: string };
const headers = (version: number) => ({ "Cache-Control": "no-store", ETag: `"${version}"` });

export const GET = withApi<Params>({ role: "user" }, async ({ actor, params }) => {
  const project = await getProject(actor.id!, assertUuid(params.id));
  return Response.json({ project }, { headers: headers(project.version) });
});

// Saving requires If-Match with the version the client last saw. Without it, two tabs could
// silently overwrite each other's work.
export const PUT = withApi<Params>({ role: "user" }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  const raw = req.headers.get("if-match");
  if (raw === null) {
    throw new ApiError(428, "precondition_required", "Send the project version in an If-Match header.");
  }
  const expected = parseIfMatch(raw);
  if (expected === null) throw new ApiError(400, "invalid_if_match", "If-Match must be a project version number.");

  await enforceLimit(projectLimiters.save, actor.id!);
  const body = await parseBody(req, updateProjectSchema, MAX_DOCUMENT_BODY_BYTES);
  const project = await updateProject(actor.id!, id, expected, body);
  return Response.json({ project }, { headers: headers(project.version) });
});

export const PATCH = withApi<Params>({ role: "user" }, async ({ req, actor, params }) => {
  const { name } = await parseBody(req, renameProjectSchema);
  return { project: await renameProject(actor.id!, assertUuid(params.id), name) };
});

// Deleting is allowed for suspended users: it only removes their own data.
export const DELETE = withApi<Params>({ role: "user", write: false }, async ({ actor, params }) => {
  await deleteProject(actor.id!, assertUuid(params.id));
  return noContent();
});
