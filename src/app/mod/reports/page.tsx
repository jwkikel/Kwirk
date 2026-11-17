import Link from "next/link";
import { requirePage } from "@/modules/auth/guards";
import { listReports } from "@/modules/moderation/reports";
import { REPORT_STATUSES } from "@/modules/moderation/validation";

export const metadata = { title: "Reports · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const PAGE = 25;

export default async function ReportQueuePage({ searchParams }: { searchParams: Promise<{ status?: string; page?: string }> }) {
  await requirePage("moderator", "/mod/reports");
  const sp = await searchParams;
  const status = (REPORT_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as (typeof REPORT_STATUSES)[number]) : "open";
  const page = Math.max(1, Math.min(4000, Number.parseInt(sp.page ?? "1", 10) || 1));
  const { items, total } = await listReports({ status, limit: PAGE, offset: (page - 1) * PAGE });
  const href = (s: string, p = 1) => `/mod/reports?status=${s}${p > 1 ? `&page=${p}` : ""}`;

  return (
    <div>
      <p>
        <Link href="/mod">← Moderation</Link>
      </p>
      <h1>Reports</h1>
      <nav aria-label="Report filter" style={{ display: "flex", gap: 12, marginBottom: 16 }}>
        {REPORT_STATUSES.map((s) => (
          <Link key={s} href={href(s)} aria-current={s === status ? "page" : undefined} style={{ fontWeight: s === status ? 700 : 400 }}>
            {s[0]!.toUpperCase() + s.slice(1)}
          </Link>
        ))}
      </nav>

      {items.length === 0 ? (
        <p data-testid="reports-empty">{status === "open" ? "No open reports." : `No ${status} reports.`}</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, display: "grid", gap: 12, maxWidth: 760 }}>
          {items.map((r) => (
            <li key={r.id} data-testid="report-row" style={{ border: "1px solid color-mix(in srgb, CanvasText 25%, transparent)", borderRadius: 8, padding: 12 }}>
              <p style={{ margin: "0 0 4px" }}>
                <strong>{r.category}</strong> · {r.target.type === "submission" ? `Submission “${r.target.title}”` : `Comment by ${r.target.authorName}`}
                {r.otherOpen > 0 && <> · +{r.otherOpen} more open</>}
              </p>
              {r.target.type === "comment" && <p style={{ margin: "0 0 4px", overflowWrap: "anywhere" }}>“{r.target.body}”</p>}
              <p style={{ margin: 0 }}>
                <small>
                  reported by {r.reporter.displayName} · {fmt.format(r.createdAt)} UTC ·{" "}
                  <Link href={`/mod/reports/${r.id}`}>Review</Link>
                </small>
              </p>
            </li>
          ))}
        </ul>
      )}
      <p>
        {page > 1 && <Link href={href(status, page - 1)}>← Newer</Link>}{" "}
        {page * PAGE < total && <Link href={href(status, page + 1)}>Next →</Link>}
      </p>
    </div>
  );
}
