import { withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { getReportDetail, nextOpenReport } from "@/modules/moderation/reports";

export const GET = withApi<{ id: string }>({ role: "moderator" }, async ({ params }) => {
  const id = assertUuid(params.id);
  return { report: await getReportDetail(id), next: await nextOpenReport(id) };
});
