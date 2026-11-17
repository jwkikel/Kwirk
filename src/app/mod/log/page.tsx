import Link from "next/link";
import { requirePage } from "@/modules/auth/guards";
import { listLog } from "@/modules/moderation/service";

export const metadata = { title: "Moderation log · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" });
const PAGE = 50;

export default async function ModerationLogPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requirePage("moderator", "/mod/log");
  const page = Math.max(1, Math.min(4000, Number.parseInt((await searchParams).page ?? "1", 10) || 1));
  const { items, total } = await listLog({ limit: PAGE, offset: (page - 1) * PAGE });

  return (
    <div>
      <p>
        <Link href="/mod">← Queue</Link>
      </p>
      <h1>Moderation log</h1>
      <p>Every decision, newest first. Entries can't be edited or removed.</p>
      {items.length === 0 ? (
        <p data-testid="log-empty">No decisions yet.</p>
      ) : (
        <table data-testid="log">
          <thead>
            <tr><th align="left">When (UTC)</th><th align="left">Moderator</th><th align="left">Action</th><th align="left">Submission</th><th align="left">Reason</th></tr>
          </thead>
          <tbody>
            {items.map((l) => (
              <tr key={l.id} data-testid="log-row">
                <td>{fmt.format(l.at)}</td>
                <td>{l.actor.displayName}</td>
                <td>{l.action}</td>
                <td>{l.targetType === "submission" ? <Link href={`/mod/submissions/${l.targetId}`}>open</Link> : l.targetType}</td>
                <td style={{ overflowWrap: "anywhere" }}>{l.reason ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p>
        {page > 1 && <Link href={`/mod/log?page=${page - 1}`}>← Newer</Link>}{" "}
        {page * PAGE < total && <Link href={`/mod/log?page=${page + 1}`}>Older →</Link>}
      </p>
    </div>
  );
}
