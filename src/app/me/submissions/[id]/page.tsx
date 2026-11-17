import Link from "next/link";
import { notFound } from "next/navigation";
import StatusBadge from "@/components/StatusBadge";
import { HttpError } from "@/lib/authz";
import { isUuid } from "@/lib/ids";
import { requirePage } from "@/modules/auth/guards";
import { getMySubmission } from "@/modules/gallery/submissions";
import SubmissionActions from "../SubmissionActions";

export const metadata = { title: "Submission preview · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

// The private preview: the author's view of a submission in any status, including work that is
// not public. Someone else's submission is a plain 404, the same as one that does not exist.
export default async function SubmissionPreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requirePage("user", `/me/submissions/${id}`);
  if (!isUuid(id)) notFound();

  let s;
  try {
    s = await getMySubmission(actor.id!, id);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) notFound();
    throw e;
  }

  return (
    <article>
      <p>
        <Link href="/me/submissions">← My Submissions</Link>
      </p>
      <h1 style={{ overflowWrap: "anywhere" }}>{s.title}</h1>
      <p>
        <StatusBadge status={s.status} /> <small>Submitted {fmt.format(s.submittedAt)} UTC</small>
      </p>
      {s.status !== "approved" && (
        <p data-testid="private-notice" style={{ color: "GrayText" }}>
          Only you{s.status === "pending" ? " and our moderators" : ""} can see this.
        </p>
      )}
      {s.statusReason && (
        <p data-testid="status-reason">
          <strong>Reason:</strong> {s.statusReason}
        </p>
      )}

      {/* eslint-disable-next-line @next/next/no-img-element -- private, access-checked image */}
      <img src={s.imageUrl} alt={s.title} style={{ maxWidth: "100%", height: "auto", background: "#222", borderRadius: 6 }} />

      {s.description && <p style={{ whiteSpace: "pre-wrap", maxWidth: 680 }}>{s.description}</p>}
      {s.tags.length > 0 && <p>Tags: {s.tags.map((t) => `#${t}`).join(" ")}</p>}

      <SubmissionActions id={s.id} status={s.status} projectId={s.project?.id ?? null} />
    </article>
  );
}
