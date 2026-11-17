import { withApi } from "@/lib/api";
import { assertUuid } from "@/lib/ids";
import { getUserDetail } from "@/modules/admin/users";

export const GET = withApi<{ id: string }>({ role: "admin" }, async ({ params }) => ({
  user: await getUserDetail(assertUuid(params.id)),
}));
