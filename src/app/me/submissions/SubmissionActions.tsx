"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, useHydrated } from "@/components/form";
import type { SubmissionStatus } from "@/lib/submission-state";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

interface Props {
  id: string;
  status: SubmissionStatus;
  /** Present while the source project still exists. */
  projectId: string | null;
}

/** What the author can do next, depending on where the submission stands. */
export default function SubmissionActions({ id, status, projectId }: Props) {
  const router = useRouter();
  const ready = useHydrated();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function withdraw() {
    setBusy(true);
    setError(undefined);
    try {
      await apiFetch(`/me/submissions/${id}/withdraw`, { method: "POST" });
      setConfirming(false);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Something went wrong.");
      router.refresh(); // the status may have changed under us (for example, just decided)
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <Link href={`/me/submissions/${id}`}>Preview</Link>
      {status === "approved" && <Link href={`/gallery/${id}`}>View in gallery</Link>}

      {status === "pending" &&
        (confirming ? (
          <>
            <span>Withdraw this submission?</span>
            <button disabled={busy || !ready} onClick={() => void withdraw()}>
              Yes, withdraw
            </button>
            <button onClick={() => setConfirming(false)}>Keep</button>
          </>
        ) : (
          <button disabled={!ready} onClick={() => setConfirming(true)}>
            Withdraw
          </button>
        ))}

      {status !== "pending" && projectId && <Link href={`/editor?project=${projectId}`}>Edit and resubmit</Link>}
      {status !== "pending" && !projectId && <small style={{ color: "GrayText" }}>(its project was deleted)</small>}
      <FormError>{error}</FormError>
    </div>
  );
}
