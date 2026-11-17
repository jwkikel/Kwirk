"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

export default function CommentForm({ id, signedIn }: { id: string; signedIn: boolean }) {
  const router = useRouter();
  const ready = useHydrated();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (!signedIn) {
    return (
      <p>
        <Link href={`/sign-in?next=${encodeURIComponent(`/gallery/${id}`)}`}>Sign in</Link> to join the conversation.
      </p>
    );
  }

  async function post() {
    setBusy(true);
    setError(undefined);
    try {
      await apiFetch(`/gallery/${id}/comments`, { method: "POST", body: { body } });
      setBody("");
      router.refresh(); // the thread is server-rendered
    } catch (e) {
      setError(e instanceof ApiRequestError ? (e.fields?.body ?? e.message) : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        void post();
      }}
      style={{ display: "grid", gap: 6, maxWidth: 560 }}
    >
      <label htmlFor="comment-body">Add a comment</label>
      <textarea id="comment-body" value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={1000} />
      <div>
        <button type="submit" disabled={busy || !ready || body.trim() === ""}>
          Post comment
        </button>
      </div>
      <FormError>{error}</FormError>
    </form>
  );
}
