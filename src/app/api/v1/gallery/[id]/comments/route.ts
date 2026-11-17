import { enforceLimit, parseBody, queryOf, validateFields, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { socialLimiters } from "@/modules/social/limits";
import { listComments, postComment } from "@/modules/social/service";
import { commentBodySchema, commentListQuerySchema } from "@/modules/social/validation";

export const GET = withApi<{ id: string }>({ role: "guest" }, async ({ req, actor, params }) =>
  listComments(assertUuid(params.id), actor.id, validateFields(commentListQuerySchema, queryOf(req))),
);

export const POST = withApi<{ id: string }>({ role: "user", verified: true }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  const { body } = await parseBody(req, commentBodySchema);
  await enforceLimit(socialLimiters.comment, actor.id!);
  const result = await postComment(actor.id!, id, body);
  return Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
});
