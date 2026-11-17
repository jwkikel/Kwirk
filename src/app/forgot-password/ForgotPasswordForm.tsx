"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";
import { Field, FormError, FormNotice, card, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

export default function ForgotPasswordForm() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const ready = useHydrated();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await apiFetch("/auth/password-reset/request", {
        method: "POST",
        body: { email: new FormData(e.currentTarget).get("email") },
      });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={card}>
      <h1 style={{ marginTop: 0 }}>Reset your password</h1>
      {sent ? (
        <FormNotice>
          If an account exists for that email, we've sent a link to reset your password. It expires in 1 hour.
        </FormNotice>
      ) : (
        <form onSubmit={submit} method="post" noValidate>
          <Field label="Email" name="email" type="email" autoComplete="email" required />
          <FormError>{error}</FormError>
          <button type="submit" disabled={busy || !ready}>
            {busy ? "Sending…" : "Send reset link"}
          </button>
        </form>
      )}
      <p style={{ marginBottom: 0 }}>
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </div>
  );
}
