import { and, eq, isNotNull } from "drizzle-orm";
import { submissions } from "@/db/schema";

/**
 * The one definition of "publicly visible". Every public read path (listings, item pages, tag
 * counts, author profiles) must filter with this, so nothing unapproved can leak by accident.
 * Image access (modules/images/service.ts) applies the same rule to image bytes.
 */
export const publiclyVisible = () =>
  and(eq(submissions.status, "approved"), isNotNull(submissions.publishedAt));
