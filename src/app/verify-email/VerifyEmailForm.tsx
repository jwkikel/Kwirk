"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, FormNotice, card, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

export default function VerifyEmailForm({ token }: { token: string }) {
  const router = useRouter();
  const ready = useHydrated();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string>();

  async function confirm() {
    setState("busy");
    setError(undefined);
    try {
      await apiFetch("/auth/email-verification/confirm", { method: "POST", body: { token } });
      setState("done");
      router.refresh(); // so the "confirm your email" banner in the header goes away at once
    } catch (e) {
      setError(e instanceof ApiRequestError ? (e.fields?.token ?? e.message) : "Something went wrong.");
      setState("idle");
    }
  }

  return (
    <div style={card}>
      <h1 style={{ marginTop: 0 }}>Confirm your email</h1>
      {state === "done" ? (
        <>
          <FormNotice>Your email address is confirmed. You can now submit work, comment, like, and report.</FormNotice>
          <Link href="/gallery">Go to the gallery</Link>
        </>
      ) : (
        <>
          <p>Press the button to confirm that this is your email address.</p>
          <FormError>{error}</FormError>
          <button disabled={!ready || state === "busy"} onClick={() => void confirm()}>
            {state === "busy" ? "Confirming…" : "Confirm my email"}
          </button>
          {error && (
            <p>
              <Link href="/sign-in">Sign in</Link> to request a new link.
            </p>
          )}
        </>
      )}
    </div>
  );
}
