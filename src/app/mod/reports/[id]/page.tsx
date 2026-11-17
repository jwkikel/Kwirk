import Link from "next/link";
import { notFound } from "next/navigation";
import { HttpError } from "@/lib/authz";
import { isUuid } from "@/lib/ids";
import { requirePage } from "@/modules/auth/guards";
import { getReportDetail, nextOpenReport } from "@/modules/moderation/reports";
import ReportActions from "./ReportActions";

export const metadata = { title: "Report · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function ReportReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePage("moderator", `/mod/reports/${id}`);
  if (!isUuid(id)) notFound();

  let r;
  try {
    r = await getReportDetail(id);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) notFound();
    throw e;
  }
  const next = await nextOpenReport(id);
  const t = r.target;

  return (
    <article>
      <p>
        <Link href="/mod/reports">← Reports</Link>
      </p>
      <h1>Report: {r.category}</h1>
      <p>
        <span data-testid="report-status" data-status={r.status}>{r.status}</span> · reported by {r.reporter.displayName} · {fmt.format(r.createdAt)} UTC
      </p>
      {r.note && (
        <p data-testid="report-note">
          <strong>Note:</strong> {r.note}
        </p>
      )}

      <section aria-labelledby="target-h">
        <h2 id="target-h" style={{ fontSize: 18 }}>Reported {t.type}</h2>
        {t.type === "submission" ? (
          <>
            <p>
              “{t.title}” by {t.authorName} · status <strong>{t.status}</strong> ·{" "}
              <Link href={`/mod/submissions/${t.id}`}>Open review page</Link>
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element -- access-checked image */}
            <img src={t.imageUrl} alt={t.title} style={{ maxWidth: "100%", maxHeight: 400, background: "#222", borderRadius: 6 }} />
          </>
        ) : (
          <>
            <p>
              Comment by {t.authorName} on “{t.submissionTitle}” · <strong data-testid="comment-status">{t.status}</strong>
            </p>
            <blockquote data-testid="reported-comment" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "8px 0" }}>{t.body}</blockquote>
          </>
        )}
      </section>

      <ReportActions id={r.id} targetType={t.type} status={r.status} next={next} />

      {r.others.length > 0 && (
        <section aria-labelledby="others-h">
          <h2 id="others-h" style={{ fontSize: 18 }}>Other reports on this {t.type}</h2>
          <ul data-testid="other-reports">
            {r.others.map((o) => (
              <li key={o.id}>
                {o.category} · {o.status} · {o.reporter} · {fmt.format(o.createdAt)} UTC{o.note ? ` — ${o.note}` : ""}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="history-h">
        <h2 id="history-h" style={{ fontSize: 18 }}>Decisions on this {t.type}</h2>
        {r.history.length === 0 ? (
          <p data-testid="no-history">None yet.</p>
        ) : (
          <ul data-testid="history">
            {r.history.map((h) => (
              <li key={h.id}>
                {fmt.format(h.at)} UTC · <strong>{h.action}</strong> by {h.actor}{h.reason ? ` — ${h.reason}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}
