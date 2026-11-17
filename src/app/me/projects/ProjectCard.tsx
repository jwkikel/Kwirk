"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

interface Props {
  id: string;
  name: string;
  thumbnailUrl: string | null;
  updated: string;
  size: string;
}

export default function ProjectCard({ id, name, thumbnailUrl, updated, size }: Props) {
  const router = useRouter();
  const ready = useHydrated();
  const [mode, setMode] = useState<"view" | "rename" | "confirm-delete">("view");
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      setMode("view");
      router.refresh();
    } catch (e) {
      setError(
        e instanceof ApiRequestError ? (e.fields ? Object.values(e.fields)[0] : e.message) : "Something went wrong.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <li
      data-testid="project-card"
      style={{ border: "1px solid color-mix(in srgb, CanvasText 25%, transparent)", borderRadius: 8, padding: 12 }}
    >
      <Link href={`/editor?project=${id}`} aria-label={`Open ${name}`}>
        {thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- private, access-checked image; optimisation not applicable
          <img
            src={thumbnailUrl}
            alt={`Preview of ${name}`}
            style={{ width: "100%", aspectRatio: "4 / 3", objectFit: "contain", background: "#222", borderRadius: 4 }}
          />
        ) : (
          <div
            style={{
              width: "100%",
              aspectRatio: "4 / 3",
              background: "#222",
              borderRadius: 4,
              display: "grid",
              placeItems: "center",
              color: "#888",
            }}
          >
            No preview
          </div>
        )}
      </Link>

      {mode === "rename" ? (
        <form
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => apiFetch(`/me/projects/${id}`, { method: "PATCH", body: { name: draft } }).then(() => undefined));
          }}
          style={{ marginTop: 8, display: "flex", gap: 6 }}
        >
          <input aria-label="New name" value={draft} maxLength={80} onChange={(e) => setDraft(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
          <button type="submit" disabled={busy || !ready}>
            Save
          </button>
          <button type="button" onClick={() => setMode("view")}>
            Cancel
          </button>
        </form>
      ) : (
        <>
          <h2 style={{ fontSize: 16, margin: "8px 0 2px", overflowWrap: "anywhere" }}>{name}</h2>
          <small style={{ color: "GrayText" }}>
            {size} · {updated}
          </small>
        </>
      )}

      {mode === "confirm-delete" ? (
        <p style={{ marginBottom: 0 }}>
          Delete “{name}”? This can't be undone.{" "}
          <button
            disabled={busy || !ready}
            onClick={() => void run(() => apiFetch(`/me/projects/${id}`, { method: "DELETE" }))}
          >
            Yes, delete
          </button>{" "}
          <button onClick={() => setMode("view")}>Keep</button>
        </p>
      ) : (
        mode === "view" && (
          <p style={{ marginBottom: 0, display: "flex", gap: 8 }}>
            <Link href={`/editor?project=${id}`}>Open</Link>
            <button disabled={!ready} onClick={() => (setDraft(name), setMode("rename"))}>
              Rename
            </button>
            <button disabled={!ready} onClick={() => setMode("confirm-delete")}>
              Delete
            </button>
          </p>
        )
      )}
      <FormError>{error}</FormError>
    </li>
  );
}
