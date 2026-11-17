import Link from "next/link";
import { listAudit } from "@/modules/admin/audit";
import { AUDIT_ACTIONS } from "@/modules/admin/validation";
import { requirePage } from "@/modules/auth/guards";
import { isUuid } from "@/lib/ids";

export const metadata = { title: "Audit log · Admin · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" });
const PAGE = 50;

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ action?: string; actor?: string; target?: string; page?: string }>;
}) {
  await requirePage("admin", "/admin/audit");
  const sp = await searchParams;
  const action = (AUDIT_ACTIONS as readonly string[]).includes(sp.action ?? "") ? sp.action : undefined;
  const actor = sp.actor && isUuid(sp.actor) ? sp.actor : undefined;
  const target = sp.target && isUuid(sp.target) ? sp.target : undefined;
  const page = Math.max(1, Math.min(4000, Number.parseInt(sp.page ?? "1", 10) || 1));
  const { items, total } = await listAudit({ action, actor, target, limit: PAGE, offset: (page - 1) * PAGE });

  const href = (p: number) => {
    const params = new URLSearchParams();
    if (action) params.set("action", action);
    if (actor) params.set("actor", actor);
    if (target) params.set("target", target);
    if (p > 1) params.set("page", String(p));
    return `/admin/audit${params.size ? `?${params}` : ""}`;
  };

  return (
    <div>
      <p>
        <Link href="/admin">← Admin</Link>
      </p>
      <h1>Audit log</h1>
      <p>Every moderation and admin action, newest first. Entries can't be edited or removed.</p>

      <form method="get" role="search" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end", marginBottom: 16 }}>
        <label>
          Action
          <br />
          <select name="action" defaultValue={action ?? ""}>
            <option value="">Any</option>
            {AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label>
          Actor id
          <br />
          <input name="actor" defaultValue={actor ?? ""} placeholder="user id" />
        </label>
        <label>
          Target id
          <br />
          <input name="target" defaultValue={target ?? ""} placeholder="user, submission, comment…" />
        </label>
        <button type="submit">Filter</button>
      </form>

      <p data-testid="audit-total">{total} entries</p>
      {items.length === 0 ? (
        <p data-testid="audit-empty">Nothing recorded.</p>
      ) : (
        <table data-testid="audit">
          <thead>
            <tr>
              <th align="left">When (UTC)</th>
              <th align="left">Actor</th>
              <th align="left">Action</th>
              <th align="left">Target</th>
              <th align="left">Reason / change</th>
            </tr>
          </thead>
          <tbody>
            {items.map((l) => (
              <tr key={l.id} data-testid="audit-row">
                <td>{fmt.format(l.at)}</td>
                <td>
                  <Link href={`/admin/users/${l.actor.id}`}>{l.actor.displayName}</Link>
                </td>
                <td>{l.action}</td>
                <td>
                  {l.targetType === "user" ? <Link href={`/admin/users/${l.targetId}`}>{l.targetLabel ?? "user"}</Link> : l.targetType === "submission" ? <Link href={`/mod/submissions/${l.targetId}`}>submission</Link> : l.targetType}
                </td>
                <td style={{ overflowWrap: "anywhere" }}>
                  {l.reason ?? ""}
                  {l.beforeAfter ? <small style={{ display: "block", color: "GrayText" }}>{JSON.stringify(l.beforeAfter)}</small> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p>
        {page > 1 && <Link href={href(page - 1)}>← Newer</Link>} {page * PAGE < total && <Link href={href(page + 1)}>Older →</Link>}
      </p>
    </div>
  );
}
