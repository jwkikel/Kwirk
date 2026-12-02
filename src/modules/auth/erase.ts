import { eq, inArray, or, sql } from "drizzle-orm";
import type { db } from "@/db";
import { comments, likes, moderationActions, projects, reports, storedImages, submissions } from "@/db/schema";
import { releaseImages } from "@/modules/images/service";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Removes everything a person created: their projects, uploaded images, submissions (in any
 * status, so approved work leaves the gallery), comments, and likes, along with other people's
 * comments, likes and reports attached to their submissions. Likes and comments they left on other
 * people's work are removed and those counters adjusted.
 *
 * Kept on purpose: the moderation log and suspension history (they refer to the anonymised account
 * and are needed to show what was decided and why), and reports the person filed about others'
 * work (they refer only to the anonymised account). Reports about content that is being erased are
 * deleted, and the log entries that pointed at them keep their text but lose the link.
 *
 * Safe to run again: with nothing left it does nothing. Returns the storage keys of image files to
 * remove; pass them to `deleteFiles` only after the transaction commits.
 */
export async function eraseUserContent(tx: Tx, userId: string): Promise<string[]> {
  const mine = tx.select({ id: submissions.id }).from(submissions).where(eq(submissions.authorId, userId));

  // Counters on other people's work: take back this person's likes and visible comments.
  await tx.execute(sql`
    update submissions s set like_count = greatest(s.like_count - l.n, 0)
    from (select submission_id, count(*)::int as n from likes where user_id = ${userId} group by submission_id) l
    where s.id = l.submission_id and s.author_id <> ${userId}`);
  await tx.execute(sql`
    update submissions s set comment_count = greatest(s.comment_count - c.n, 0)
    from (select submission_id, count(*)::int as n from comments
          where author_id = ${userId} and status = 'visible' group by submission_id) c
    where s.id = c.submission_id and s.author_id <> ${userId}`);

  // Comments to erase: this person's, and anyone's on this person's submissions.
  const doomedComments = tx
    .select({ id: comments.id })
    .from(comments)
    .where(or(eq(comments.authorId, userId), inArray(comments.submissionId, mine)));

  // Reports about erased content. The log keeps its entries but loses the link to the report.
  const doomedReports = tx
    .select({ id: reports.id })
    .from(reports)
    .where(or(inArray(reports.submissionId, mine), inArray(reports.commentId, doomedComments)));
  await tx.update(moderationActions).set({ reportId: null }).where(inArray(moderationActions.reportId, doomedReports));
  await tx.delete(reports).where(or(inArray(reports.submissionId, mine), inArray(reports.commentId, doomedComments)));

  await tx.delete(likes).where(or(eq(likes.userId, userId), inArray(likes.submissionId, mine)));
  await tx
    .update(comments)
    .set({ parentId: null })
    .where(inArray(comments.parentId, doomedComments));
  await tx.delete(comments).where(or(eq(comments.authorId, userId), inArray(comments.submissionId, mine)));

  await tx.delete(submissions).where(eq(submissions.authorId, userId)); // submission_tags cascade
  await tx.delete(projects).where(eq(projects.ownerId, userId));

  const owned = await tx.select({ id: storedImages.id }).from(storedImages).where(eq(storedImages.ownerId, userId));
  return releaseImages(tx, owned.map((i) => i.id));
}
