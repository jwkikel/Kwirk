import Link from "next/link";
import { notFound } from "next/navigation";
import { HttpError } from "@/lib/authz";
import { isUuid } from "@/lib/ids";
import { getUserDetail } from "@/modules/admin/users";
import { requirePage } from "@/modules/auth/guards";
import AdminUserActions from "./AdminUserActions";

export const metadata = { title: "User · Admin · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function AdminUserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requirePage("admin", `/admin/users/${id}`);
  if (!isUuid(id)) notFound();

  let u;
  try {
    u = await getUserDetail(id);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) notFound();
    throw e;
  }
  const a = u.activity;

  return (
    <article>
      <p>
        <Link href="/admin/users">← Users</Link>
      </p>
      <h1 style={{ overflowWrap: "anywhere" }}>{u.displayName}</h1>
      <p>
        {u.email} · joined {fmt.format(u.createdAt)} UTC · role <strong data-testid="user-role">{u.role}</strong> ·{" "}
        <span data-testid="user-status">{u.deleted ? "deleted" : u.suspended ? "suspended" : "active"}</span>
      </p>
      <p>
        <Link href={`/admin/audit?target=${u.id}`}>Actions taken on this user</Link>
      </p>

      <section aria-labelledby="activity-h">
        <h2 id="activity-h" style={{ fontSize: 18 }}>Activity</h2>
        <p data-testid="user-activity">
          {a.projects} projects · {a.submissions.total} submissions ({a.submissions.approved} approved, {a.submissions.rejected} rejected,{" "}
          {a.submissions.pending} pending) · {a.comments} comments · {a.likesGiven} likes given · {a.reportsFiled} reports filed
        </p>
      </section>

      <AdminUserActions
        userId={u.id}
        role={u.role}
        isSelf={u.id === actor.id}
        deleted={u.deleted}
        activeSuspensionId={u.suspensions.find((s) => s.active)?.id ?? null}
      />

      <section aria-labelledby="susp-h">
        <h2 id="susp-h" style={{ fontSize: 18 }}>Suspension history</h2>
        {u.suspensions.length === 0 ? (
          <p data-testid="no-suspensions">None.</p>
        ) : (
          <ul data-testid="suspensions">
            {u.suspensions.map((s) => (
              <li key={s.id} data-active={s.active}>
                {fmt.format(s.startsAt)} → {s.endsAt ? fmt.format(s.endsAt) : "until lifted"} UTC · by {s.imposedBy} · “{s.reason}”
                {s.active && <strong> (active)</strong>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}
