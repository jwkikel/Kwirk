import Link from "next/link";
import { adminOverview } from "@/modules/admin/users";
import { requirePage } from "@/modules/auth/guards";

export const metadata = { title: "Admin · MegaFlair" };

// Admin hub: user management, audit log, asset catalogue. Admin only.
export default async function AdminPage() {
  await requirePage("admin", "/admin");
  const o = await adminOverview();

  return (
    <div>
      <h1>Admin</h1>
      <p data-testid="admin-overview">
        {o.users} users · {o.admins} admins · {o.moderators} moderators · {o.suspended} currently suspended
      </p>
      <ul style={{ lineHeight: 1.9 }}>
        <li>
          <Link href="/admin/users">Users</Link>: search, change roles, suspend and reinstate
        </li>
        <li>
          <Link href="/admin/audit">Audit log</Link>: every moderation and admin action
        </li>
        <li>
          <Link href="/admin/assets">Asset catalogue</Link>: stamps and effects offered in the editor
        </li>
        <li>
          <Link href="/mod">Moderation</Link>
        </li>
      </ul>
    </div>
  );
}
