import { enforceLimit, parseBody, withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { socialLimiters } from "@/modules/social/limits";
import { reportSubmission } from "@/modules/social/service";
import { reportBodySchema } from "@/modules/social/validation";

export const POST = withApi<{ id: string }>({ role: "user", verified: true }, async ({ req, actor, params }) => {
  const id = assertUuid(params.id);
  const input = await parseBody(req, reportBodySchema);
  await enforceLimit(socialLimiters.report, actor.id!);
  const report = await reportSubmission(actor.id!, id, input);
  return Response.json({ report }, { status: 201, headers: { "Cache-Control": "no-store" } });
});
