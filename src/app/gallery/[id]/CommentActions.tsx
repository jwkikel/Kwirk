"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";
import ReportControl from "./ReportControl";

interface Props {
  commentId: string;
  mine: boolean;
  signedIn: boolean;
  canModerate: boolean;
  returnTo: string;
}

/** Per-comment controls: delete your own, report someone else's, remove as a moderator. */
export default function CommentActions({ commentId, mine, signedIn, canModerate, returnTo }: Props) {
  const router = useRouter();
  const ready = useHydrated();
  const [mode, setMode] = useState<"delete" | "remove" | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      if (mode === "delete") await apiFetch(`/comments/${commentId}`, { method: "DELETE" });
      else await apiFetch(`/mod/comments/${commentId}/remove`, { method: "POST", body: { reason } });
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiRequestError ? (e.fields?.reason ?? e.message) : "Something went wrong.");
      router.refresh(); // it may already be gone
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 14 }}>
      {mode === null && mine && (
        <button disabled={!ready} onClick={() => setMode("delete")}>
          Delete
        </button>
      )}
      {mode === null && !mine && <ReportControl kind="comment" id={commentId} signedIn={signedIn} returnTo={returnTo} />}
      {mode === null && !mine && canModerate && (
        <button disabled={!ready} onClick={() => setMode("remove")}>
          Remove (moderator)…
        </button>
      )}

      {mode === "delete" && (
        <>
          <span>Delete this comment?</span>
          <button disabled={busy || !ready} onClick={() => void run()}>
            Yes, delete
          </button>
          <button onClick={() => setMode(null)}>Keep</button>
        </>
      )}
      {mode === "remove" && (
        <form
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
          style={{ display: "flex", gap: 8, alignItems: "center" }}
        >
          <label>
            Reason{" "}
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required />
          </label>
          <button type="submit" disabled={busy || !ready || reason.trim() === ""}>
            Confirm remove
          </button>
          <button type="button" onClick={() => setMode(null)}>
            Cancel
          </button>
        </form>
      )}
      <FormError>{error}</FormError>
    </div>
  );
}
