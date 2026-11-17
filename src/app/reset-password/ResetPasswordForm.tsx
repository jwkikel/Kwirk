"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";
import { Field, FormError, FormNotice, card, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

export default function ResetPasswordForm({ token }: { token: string }) {
  const [done, setDone] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const ready = useHydrated();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const newPassword = String(form.get("newPassword") ?? "");
    setError(undefined);
    setFields({});
    if (newPassword !== form.get("confirm")) {
      setFields({ confirm: "Passwords don't match." });
      return;
    }
    setBusy(true);
    try {
      await apiFetch("/auth/password-reset/confirm", { method: "POST", body: { token, newPassword } });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiRequestError && err.fields?.newPassword) setFields({ newPassword: err.fields.newPassword });
      else setError(err instanceof ApiRequestError ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={card}>
      <h1 style={{ marginTop: 0 }}>Choose a new password</h1>
      {done ? (
        <>
          <FormNotice>Your password has been changed. Every device has been signed out.</FormNotice>
          <Link href="/sign-in">Sign in</Link>
        </>
      ) : (
        <form onSubmit={submit} method="post" noValidate>
          <Field
            label="New password"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            required
            hint="At least 10 characters."
            error={fields.newPassword}
          />
          <Field
            label="Confirm new password"
            name="confirm"
            type="password"
            autoComplete="new-password"
            required
            error={fields.confirm}
          />
          <FormError>{error}</FormError>
          <button type="submit" disabled={busy || !ready}>
            {busy ? "Saving…" : "Change password"}
          </button>
          {error && (
            <p>
              <Link href="/forgot-password">Request a new link</Link>
            </p>
          )}
        </form>
      )}
    </div>
  );
}
