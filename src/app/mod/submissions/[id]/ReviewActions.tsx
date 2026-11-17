"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, FormNotice, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";
import type { SubmissionStatus } from "@/lib/submission-state";

interface Props {
  id: string;
  status: SubmissionStatus;
  isOwn: boolean;
  /** The next pending submission this moderator may review, if any. */
  next: string | null;
}

type Mode = "reject" | "unpublish" | null;

/** Decision controls. The server enforces every rule; this only offers what is currently allowed. */
export default function ReviewActions({ id, status, isOwn, next }: Props) {
  const router = useRouter();
  const ready = useHydrated();
  const [mode, setMode] = useState<Mode>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  async function submit(action: "approve" | "reject" | "unpublish") {
    setBusy(true);
    setError(undefined);
    try {
      await apiFetch(`/mod/submissions/${id}/${action}`, {
        method: "POST",
        ...(action !== "approve" && { body: { reason } }),
      });
      setDone(`Submission ${action === "approve" ? "approved" : action === "reject" ? "rejected" : "unpublished"}.`);
      setMode(null);
      setReason("");
      // Stay on the page so the outcome is visible; the "next" link below keeps the queue moving.
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Something went wrong.");
      router.refresh(); // someone else may have decided it first
    } finally {
      setBusy(false);
    }
  }

  const canDecide = status === "pending" && !isOwn;
  const canUnpublish = status === "approved";

  return (
    <div data-testid="review-actions" style={{ margin: "16px 0", display: "grid", gap: 8, maxWidth: 520 }}>
      {status === "pending" && isOwn && (
        <p data-testid="self-review-note" style={{ color: "GrayText" }}>
          This is your own submission, so another moderator has to review it.
        </p>
      )}
      {!canDecide && !canUnpublish && status !== "pending" && (
        <p style={{ color: "GrayText" }}>This submission has been decided; there is nothing more to do.</p>
      )}

      {mode === null && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {canDecide && (
            <>
              <button disabled={busy || !ready} onClick={() => void submit("approve")}>Approve</button>
              <button disabled={!ready} onClick={() => setMode("reject")}>Reject…</button>
            </>
          )}
          {canUnpublish && (
            <button disabled={!ready} onClick={() => setMode("unpublish")}>Unpublish…</button>
          )}
        </div>
      )}

      {mode !== null && (
        <form
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(mode);
          }}
        >
          <label htmlFor="reason" style={{ display: "block", marginBottom: 4 }}>
            Reason (shown to the author)
          </label>
          <textarea
            id="reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={3}
            required
            style={{ width: "100%", boxSizing: "border-box", padding: 6 }}
          />
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button type="submit" disabled={busy || !ready || reason.trim() === ""}>
              {mode === "reject" ? "Confirm reject" : "Confirm unpublish"}
            </button>
            <button type="button" onClick={() => { setMode(null); setError(undefined); }}>Cancel</button>
          </div>
        </form>
      )}

      <FormNotice>{done}</FormNotice>
      <FormError>{error}</FormError>
      {next && (
        <p>
          <Link href={`/mod/submissions/${next}`} data-testid="next-link">
            Next waiting submission →
          </Link>
        </p>
      )}
    </div>
  );
}
