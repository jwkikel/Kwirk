import Link from "next/link";
import StatusBadge from "@/components/StatusBadge";
import type { SubmissionStatus } from "@/lib/submission-state";
import { requirePage } from "@/modules/auth/guards";
import { listQueue, moderationSummary } from "@/modules/moderation/service";
import { MOD_STATUSES } from "@/modules/moderation/validation";

export const metadata = { title: "Moderation · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const PAGE = 25;

// Moderation hub: the submission queue (oldest first). Moderator or admin.
export default async function ModerationHubPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  const actor = await requirePage("moderator", "/mod");
  const sp = await searchParams;
  const status = (MOD_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as SubmissionStatus) : "pending";
  const page = Math.max(1, Math.min(4000, Number.parseInt(sp.page ?? "1", 10) || 1));

  const [summary, { items, total }] = await Promise.all([
    moderationSummary(),
    listQueue(actor.id!, { status, limit: PAGE, offset: (page - 1) * PAGE }),
  ]);
  const href = (s: string, p = 1) => `/mod?status=${s}${p > 1 ? `&page=${p}` : ""}`;

  return (
    <div>
      <h1>Moderation</h1>
      <p>
        <strong data-testid="pending-count">{summary.pending}</strong> waiting for review ·{" "}
        <Link href="/mod/reports">
          Reports (<span data-testid="open-reports-count">{summary.openReports}</span> open)
        </Link>{" "}
        · <Link href="/mod/log">Moderation log</Link> · <Link href="/guidelines">Guidelines</Link>
      </p>

      <nav aria-label="Queue filter" style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
        {MOD_STATUSES.map((s) => (
          <Link key={s} href={href(s)} aria-current={s === status ? "page" : undefined} style={{ fontWeight: s === status ? 700 : 400 }}>
            {s[0]!.toUpperCase() + s.slice(1)}
          </Link>
        ))}
      </nav>

      {items.length === 0 ? (
        <p data-testid="queue-empty">{status === "pending" ? "Nothing is waiting for review. 🎉" : `No ${status} submissions.`}</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, display: "grid", gap: 12, maxWidth: 760 }}>
          {items.map((s) => (
            <li
              key={s.id}
              data-testid="queue-row"
              style={{
                display: "grid",
                gridTemplateColumns: "120px 1fr",
                gap: 16,
                border: "1px solid color-mix(in srgb, CanvasText 25%, transparent)",
                borderRadius: 8,
                padding: 12,
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- access-checked image */}
              <img src={s.thumbnailUrl} alt={`Thumbnail of ${s.title}`} style={{ width: 120, height: 90, objectFit: "contain", background: "#222", borderRadius: 4 }} />
              <div>
                <h2 style={{ fontSize: 18, margin: "0 0 4px", overflowWrap: "anywhere" }}>
                  <Link href={`/mod/submissions/${s.id}`}>{s.title}</Link>
                </h2>
                <p style={{ margin: 0 }}>
                  <StatusBadge status={s.status} /> <small>by {s.author.displayName}{s.isOwn ? " (you)" : ""} · {fmt.format(s.submittedAt)} UTC</small>
                </p>
                {s.scanFlags.length > 0 && (
                  <p data-testid="scan-flag" style={{ margin: "4px 0 0", color: "#b45309" }}>
                    ⚠ Flagged by screening: {s.scanFlags.join(", ")}
                  </p>
                )}
              </div>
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
