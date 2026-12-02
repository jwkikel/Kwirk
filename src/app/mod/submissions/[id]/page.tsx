import Link from "next/link";
import { notFound } from "next/navigation";
import StatusBadge from "@/components/StatusBadge";
import { HttpError } from "@/lib/authz";
import { isUuid } from "@/lib/ids";
import { requirePage } from "@/modules/auth/guards";
import { getReviewDetail, nextPending } from "@/modules/moderation/service";
import ReviewActions from "./ReviewActions";

export const metadata = { title: "Review · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requirePage("moderator", `/mod/submissions/${id}`);
  if (!isUuid(id)) notFound();

  let s;
  try {
    s = await getReviewDetail(actor.id!, id);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) notFound();
    throw e;
  }
  const next = await nextPending(actor.id!, id);

  return (
    <article>
      <p>
        <Link href="/mod">← Queue</Link>
      </p>
      <h1 style={{ overflowWrap: "anywhere" }}>{s.title}</h1>
      <p>
        <StatusBadge status={s.status} /> <small>Submitted {fmt.format(s.submittedAt)} UTC by {s.author.displayName}</small>
      </p>

      {s.scanFlags.length > 0 && (
        <p data-testid="scan-flag" role="note" style={{ color: "#b45309" }}>
          <strong>⚠ Flagged by automatic screening:</strong> {s.scanFlags.join(", ")}. This is a hint, not a decision.
        </p>
      )}

      {/* eslint-disable-next-line @next/next/no-img-element -- access-checked image */}
      <img src={s.imageUrl} alt={s.title} style={{ maxWidth: "100%", height: "auto", background: "#222", borderRadius: 6 }} />

      {s.description && <p style={{ whiteSpace: "pre-wrap", maxWidth: 680 }}>{s.description}</p>}
      {s.tags.length > 0 && <p>Tags: {s.tags.map((t) => `#${t}`).join(" ")}</p>}
      {s.statusReason && (
        <p data-testid="status-reason">
          <strong>Reason on record:</strong> {s.statusReason}
        </p>
      )}

      <ReviewActions id={s.id} status={s.status} isOwn={s.isOwn} next={next} />

      <section aria-labelledby="author-h">
        <h2 id="author-h" style={{ fontSize: 18 }}>Author</h2>
        <p data-testid="author-record">
          {s.author.displayName} · joined {fmt.format(s.author.joinedAt)} UTC · {s.author.total} submissions,{" "}
          {s.author.approved} approved, {s.author.rejected} rejected
        </p>
      </section>

      <section aria-labelledby="history-h">
        <h2 id="history-h" style={{ fontSize: 18 }}>Decisions on this submission</h2>
        {s.history.length === 0 ? (
          <p data-testid="no-history">None yet.</p>
        ) : (
          <ul data-testid="history">
            {s.history.map((h) => (
              <li key={h.id}>
                {fmt.format(h.at)} UTC · <strong>{h.action}</strong> by {h.actor}
                {h.reason ? ` — ${h.reason}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}
