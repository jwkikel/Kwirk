"use client";

import type Konva from "konva";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Field, FormError } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";
import { renderSnapshot } from "./export";

interface Props {
  projectId: string;
  defaultTitle: string;
  canvasWidth: number;
  getStage: () => Konva.Stage | null;
  onClose: () => void;
}

/** Splits "sky, golden hour  sunset" style input into tag candidates; the server normalises them. */
const parseTags = (raw: string) =>
  raw
    .split(/[,\n]+/)
    .map((t) => t.trim())
    .filter(Boolean);

export default function SubmitDialog({ projectId, defaultTitle, canvasWidth, getStage, onClose }: Props) {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [pendingLink, setPendingLink] = useState(false);
  const [busy, setBusy] = useState(false);

  // A native <dialog> gives us a focus trap, the Escape key, and the inert backdrop for free.
  //
  // There is deliberately no cleanup that calls dialog.close(): removing the element from the page
  // already takes a modal dialog out of the top layer. In development React runs effects twice, and
  // a close() in the cleanup fired a `close` event that told the parent to unmount the dialog the
  // instant it opened (so "Submit to gallery" appeared to do nothing).
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const stage = getStage();
    if (!stage) return;
    const form = new FormData(e.currentTarget);

    setBusy(true);
    setError(undefined);
    setFields({});
    setPendingLink(false);
    try {
      const snapshot = await renderSnapshot(stage, canvasWidth);
      const body = new FormData();
      body.append("file", snapshot, "snapshot");
      body.append("title", String(form.get("title") ?? ""));
      body.append("description", String(form.get("description") ?? ""));
      body.append("tags", JSON.stringify(parseTags(String(form.get("tags") ?? ""))));
      body.append("guidelinesAccepted", form.get("guidelinesAccepted") === "on" ? "true" : "false");

      await apiFetch(`/me/projects/${projectId}/submissions`, { method: "POST", formData: body });
      router.push("/me/submissions");
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.fields) setFields(err.fields);
        else setError(err.message);
        setPendingLink(err.code === "already_pending" || err.code === "too_many_pending");
      } else {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      }
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current.close()} // a click on the backdrop closes it
      style={{ maxWidth: 460, width: "90vw", borderRadius: 8, padding: 20 }}
    >
      <h2 id={headingId} style={{ marginTop: 0 }}>
        Submit to the gallery
      </h2>
      <p>
        A moderator reviews every submission before it appears. Until then only you can see it.
      </p>

      <form onSubmit={submit} method="post" noValidate>
        <Field label="Title" name="title" defaultValue={defaultTitle} maxLength={80} required error={fields.title} />
        <div style={{ marginBottom: 12 }}>
          <label htmlFor="submit-description" style={{ display: "block", marginBottom: 4 }}>
            Description (optional)
          </label>
          <textarea
            id="submit-description"
            name="description"
            rows={3}
            maxLength={500}
            style={{ width: "100%", boxSizing: "border-box", padding: 6 }}
            aria-invalid={fields.description ? true : undefined}
          />
          {fields.description && <small style={{ color: "#d33" }}>{fields.description}</small>}
        </div>
        <Field
          label="Tags (optional)"
          name="tags"
          placeholder="sky, golden hour"
          hint="Up to 5, separated by commas."
          error={fields.tags}
        />

        <label style={{ display: "block", marginBottom: 4 }}>
          <input type="checkbox" name="guidelinesAccepted" /> I have read and accept the{" "}
          <Link href="/guidelines" target="_blank">
            content guidelines
          </Link>
          .
        </label>
        {fields.guidelinesAccepted && (
          <small style={{ color: "#d33", display: "block", marginBottom: 8 }}>{fields.guidelinesAccepted}</small>
        )}
        {fields.file && <FormError>{fields.file}</FormError>}

        <FormError>{error}</FormError>
        {pendingLink && (
          <p>
            <Link href="/me/submissions">Go to My Submissions</Link>
          </p>
        )}

        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button type="submit" disabled={busy}>
            {busy ? "Submitting…" : "Submit"}
          </button>
          <button type="button" onClick={() => ref.current?.close()} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
