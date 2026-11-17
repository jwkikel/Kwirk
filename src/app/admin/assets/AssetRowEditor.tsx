"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

interface Asset {
  id: string;
  kind: string;
  name: string;
  category: string;
  active: boolean;
  builtin: boolean;
}

/** One catalogue row: rename, recategorise, retire or restore. */
export default function AssetRowEditor({ asset }: { asset: Asset }) {
  const router = useRouter();
  const ready = useHydrated();
  const [name, setName] = useState(asset.name);
  const [category, setCategory] = useState(asset.category);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function patch(body: Record<string, unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await apiFetch(`/admin/assets/${asset.id}`, { method: "PATCH", body });
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiRequestError ? (e.fields?.name ?? e.fields?.category ?? e.message) : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  const changed = name.trim() !== asset.name || category.trim() !== asset.category;
  return (
    <tr data-testid="asset-row" data-active={asset.active}>
      <td>{asset.kind}</td>
      <td>
        <input aria-label={`Name of ${asset.name}`} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      </td>
      <td>
        <input aria-label={`Category of ${asset.name}`} value={category} maxLength={30} onChange={(e) => setCategory(e.target.value)} />
      </td>
      <td>{asset.active ? "yes" : "retired"}</td>
      <td style={{ whiteSpace: "nowrap" }}>
        <button disabled={busy || !ready || !changed} onClick={() => void patch({ name: name.trim(), category: category.trim() })}>
          Save
        </button>{" "}
        <button disabled={busy || !ready} onClick={() => void patch({ active: !asset.active })}>
          {asset.active ? "Retire" : "Restore"}
        </button>
        {error && (
          <small role="alert" data-testid="form-error" style={{ color: "#d33", display: "block" }}>
            {error}
          </small>
        )}
      </td>
    </tr>
  );
}
