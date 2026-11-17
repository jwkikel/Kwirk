"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, FormNotice, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

interface Props {
  id: string;
  targetType: "submission" | "comment";
  status: "open" | "dismissed" | "actioned";
  next: string | null;
}

/** Dismiss, or take the action that fits the target. The server enforces every rule. */
export default function ReportActions({ id, targetType, status, next }: Props) {
  const router = useRouter();
  const ready = useHydrated();
  const [mode, setMode] = useState<"action" | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  const effect = targetType === "comment" ? "remove_comment" : "unpublish_submission";
  const actionLabel = targetType === "comment" ? "Remove comment" : "Unpublish submission";

  async function call(path: "dismiss" | "action", body: unknown, message: string) {
    setBusy(true);
    setError(undefined);
    try {
      await apiFetch(`/mod/reports/${id}/${path}`, { method: "POST", body });
      setDone(message);
      setMode(null);
      setReason("");
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiRequestError ? (e.fields?.reason ?? e.message) : "Something went wrong.");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="report-actions" style={{ margin: "16px 0", display: "grid", gap: 8, maxWidth: 520 }}>
      {status !== "open" ? (
        <p style={{ color: "GrayText" }}>This report has been {status}; there is nothing more to do.</p>
      ) : mode === null ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button disabled={busy || !ready} onClick={() => void call("dismiss", {}, "Report dismissed.")}>
            Dismiss
          </button>
          <button disabled={!ready} onClick={() => setMode("action")}>
            {actionLabel}…
          </button>
        </div>
      ) : (
        <form
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            void call("action", { effect, reason }, targetType === "comment" ? "Comment removed." : "Submission unpublished.");
          }}
        >
          <label htmlFor="reason" style={{ display: "block", marginBottom: 4 }}>
            Reason (recorded in the moderation log{targetType === "submission" ? " and shown to the author" : ""})
          </label>
          <textarea id="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} required style={{ width: "100%", boxSizing: "border-box", padding: 6 }} />
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button type="submit" disabled={busy || !ready || reason.trim() === ""}>
              Confirm: {actionLabel.toLowerCase()}
            </button>
            <button type="button" onClick={() => setMode(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <FormNotice>{done}</FormNotice>
      <FormError>{error}</FormError>
      {next && (
        <p>
          <Link href={`/mod/reports/${next}`} data-testid="next-report-link">
            Next open report →
          </Link>
        </p>
      )}
    </div>
  );
}
