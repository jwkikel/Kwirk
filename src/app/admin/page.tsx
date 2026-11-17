import { requirePage } from "@/modules/auth/guards";

// User management, audit log. Admin only.
export default async function AdminPage() {
  await requirePage("admin", "/admin");
  return <h1>Admin</h1>;
}
