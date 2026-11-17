"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { FormError, FormNotice, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

interface Props {
  kind: "submission" | "comment";
  id: string;
  signedIn: boolean;
  /** Where to send a signed-out visitor back to after signing in. */
  returnTo: string;
}

const CATEGORIES = [
  ["spam", "Spam"],
  ["inappropriate", "Inappropriate or abusive"],
  ["copyright", "Copyright"],
  ["other", "Something else"],
] as const;

/** A small inline form: "Report" opens it, and sending it files a report for moderators. */
export default function ReportControl({ kind, id, signedIn, returnTo }: Props) {
  const ready = useHydrated();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  if (!signedIn) {
    return <Link href={`/sign-in?next=${encodeURIComponent(returnTo)}`}>Sign in to report</Link>;
  }
  if (done) return <FormNotice>{done}</FormNotice>;
  if (!open) {
    return (
      <button disabled={!ready} onClick={() => setOpen(true)} data-testid={`report-${kind}`}>
        Report
      </button>
    );
  }

  async function send() {
    setBusy(true);
    setError(undefined);
    try {
      await apiFetch(kind === "submission" ? `/gallery/${id}/reports` : `/comments/${id}/reports`, {
        method: "POST",
        body: { category, note },
      });
      setDone("Thanks. A moderator will take a look.");
    } catch (e) {
      if (e instanceof ApiRequestError && e.code === "already_reported") setDone("You've already reported this.");
      else setError(e instanceof ApiRequestError ? (e.fields?.category ?? e.fields?.note ?? e.message) : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      method="post"
      aria-label={`Report this ${kind}`}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      style={{ display: "grid", gap: 6, maxWidth: 360, margin: "6px 0" }}
    >
      <label htmlFor={`${uid}-cat`}>Why are you reporting this?</label>
      <select id={`${uid}-cat`} value={category} onChange={(e) => setCategory(e.target.value)} required>
        <option value="" disabled>
          Choose…
        </option>
        {CATEGORIES.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <label htmlFor={`${uid}-note`}>Details (optional)</label>
      <textarea id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit" disabled={busy || !ready || category === ""}>
          Send report
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      <FormError>{error}</FormError>
    </form>
  );
}
