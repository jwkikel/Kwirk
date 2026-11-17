import { withApi } from "@/lib/api";
import { moderationSummary } from "@/modules/moderation/service";

export const GET = withApi({ role: "moderator" }, async () => moderationSummary());
