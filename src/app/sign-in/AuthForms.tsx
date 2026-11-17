"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Field, FormError, card, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

type Mode = "signin" | "signup";

export default function AuthForms({ next, initialMode }: { next: string; initialMode: Mode }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const ready = useHydrated();

  const switchTo = (m: Mode) => {
    setMode(m);
    setFields({});
    setError(undefined);
  };

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(undefined);
    setFields({});
    try {
      if (mode === "signin") {
        await apiFetch("/auth/login", {
          method: "POST",
          body: { email: form.get("email"), password: form.get("password") },
        });
      } else {
        await apiFetch("/auth/register", {
          method: "POST",
          body: {
            email: form.get("email"),
            displayName: form.get("displayName"),
            password: form.get("password"),
          },
        });
      }
      router.replace(next);
      router.refresh();
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.fields) setFields(err.fields);
        else if (err.code === "email_taken") setFields({ email: err.message });
        else if (err.code === "display_name_taken") setFields({ displayName: err.message });
        else setError(err.message); // e.g. invalid_credentials, rate_limited
      } else {
        setError("Something went wrong.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={card}>
      <h1 style={{ marginTop: 0 }}>{mode === "signin" ? "Sign in" : "Create an account"}</h1>
      <form onSubmit={submit} method="post" noValidate>
        <Field label="Email" name="email" type="email" autoComplete="email" required error={fields.email} />
        {mode === "signup" && (
          <Field
            label="Display name"
            name="displayName"
            autoComplete="username"
            required
            hint="3–30 letters, numbers, _ or -. Shown publicly."
            error={fields.displayName}
          />
        )}
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
          required
          hint={mode === "signup" ? "At least 10 characters." : undefined}
          error={fields.password}
        />
        <FormError>{error}</FormError>
        <button type="submit" disabled={busy || !ready}>
          {busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}
        </button>
      </form>

      <p style={{ marginBottom: 0 }}>
        {mode === "signin" ? (
          <>
            New here?{" "}
            <button type="button" onClick={() => switchTo("signup")}>
              Create an account
            </button>{" "}
            · <Link href="/forgot-password">Forgot password?</Link>
          </>
        ) : (
          <>
            Already have an account?{" "}
            <button type="button" onClick={() => switchTo("signin")}>
              Sign in
            </button>
          </>
        )}
      </p>
    </div>
  );
}
