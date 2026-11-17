import Link from "next/link";
import { listAllAssets } from "@/modules/admin/assets";
import { requirePage } from "@/modules/auth/guards";
import AssetRowEditor from "./AssetRowEditor";

export const metadata = { title: "Assets · Admin · MegaFlair" };

export default async function AdminAssetsPage() {
  await requirePage("admin", "/admin/assets");
  const items = await listAllAssets();

  return (
    <div>
      <p>
        <Link href="/admin">← Admin</Link>
      </p>
      <h1>Asset catalogue</h1>
      <p>
        Stamps and effects the editor offers. Retiring one hides it from the palette; projects that already use it keep
        working. Assets are never deleted.
      </p>
      <table data-testid="asset-table">
        <thead>
          <tr>
            <th align="left">Kind</th>
            <th align="left">Name</th>
            <th align="left">Category</th>
            <th align="left">Offered</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <AssetRowEditor key={a.id} asset={a} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
