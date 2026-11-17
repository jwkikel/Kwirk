import { enforceLimit, parseBody, withApi } from "@/lib/api";
import { projectLimiters } from "@/modules/projects/limits";
import { createProject, listProjects } from "@/modules/projects/service";
import { MAX_DOCUMENT_BODY_BYTES, createProjectSchema } from "@/modules/projects/validation";

export const GET = withApi({ role: "user" }, async ({ actor }) => ({
  items: await listProjects(actor.id!),
}));

export const POST = withApi({ role: "user" }, async ({ req, actor }) => {
  await enforceLimit(projectLimiters.save, actor.id!);
  const body = await parseBody(req, createProjectSchema, MAX_DOCUMENT_BODY_BYTES);
  const project = await createProject(actor.id!, body);
  return Response.json(
    { project },
    { status: 201, headers: { "Cache-Control": "no-store", ETag: `"${project.version}"` } },
  );
});
