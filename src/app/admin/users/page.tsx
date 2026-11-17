import Link from "next/link";
import { listUsers } from "@/modules/admin/users";
import { ROLE_VALUES } from "@/modules/admin/validation";
import { requirePage } from "@/modules/auth/guards";

export const metadata = { title: "Users · Admin · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const PAGE = 25;

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; role?: string; deleted?: string; page?: string }>;
}) {
  await requirePage("admin", "/admin/users");
  const sp = await searchParams;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const role = (ROLE_VALUES as readonly string[]).includes(sp.role ?? "") ? (sp.role as (typeof ROLE_VALUES)[number]) : undefined;
  const includeDeleted = sp.deleted === "1";
  const page = Math.max(1, Math.min(4000, Number.parseInt(sp.page ?? "1", 10) || 1));
  const { items, total } = await listUsers({ q: q || undefined, role, includeDeleted, limit: PAGE, offset: (page - 1) * PAGE });

  const href = (p: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (role) params.set("role", role);
    if (includeDeleted) params.set("deleted", "1");
    if (p > 1) params.set("page", String(p));
    return `/admin/users${params.size ? `?${params}` : ""}`;
  };

  return (
    <div>
      <p>
        <Link href="/admin">← Admin</Link>
      </p>
      <h1>Users</h1>
      <form method="get" role="search" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end", marginBottom: 16 }}>
        <label>
          Search
          <br />
          <input name="q" defaultValue={q} placeholder="email or display name" maxLength={100} />
        </label>
        <label>
          Role
          <br />
          <select name="role" defaultValue={role ?? ""}>
            <option value="">Any</option>
            {ROLE_VALUES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" name="deleted" value="1" defaultChecked={includeDeleted} /> Include deleted
        </label>
        <button type="submit">Search</button>
      </form>

      <p data-testid="user-total">{total} found</p>
      <table data-testid="user-table">
        <thead>
          <tr>
            <th align="left">Name</th>
            <th align="left">Email</th>
            <th align="left">Role</th>
            <th align="left">Status</th>
            <th align="left">Joined (UTC)</th>
          </tr>
        </thead>
        <tbody>
          {items.map((u) => (
            <tr key={u.id} data-testid="user-row">
              <td>
                <Link href={`/admin/users/${u.id}`}>{u.displayName}</Link>
              </td>
              <td>{u.email}</td>
              <td>{u.role}</td>
              <td>{u.deleted ? "deleted" : u.suspended ? "suspended" : "active"}</td>
              <td>{fmt.format(u.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        {page > 1 && <Link href={href(page - 1)}>← Previous</Link>} {page * PAGE < total && <Link href={href(page + 1)}>Next →</Link>}
      </p>
    </div>
  );
}
