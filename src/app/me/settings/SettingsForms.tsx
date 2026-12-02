"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Field, FormError, FormNotice, card, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

interface Result {
  fields: Record<string, string>;
  error?: string;
  notice?: string;
}
const EMPTY: Result = { fields: {} };

/** Run a form action and translate API errors into field and general messages. */
function useAction(run: (form: FormData) => Promise<string | void>) {
  const [state, setState] = useState<Result>(EMPTY);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    setBusy(true);
    setState(EMPTY);
    try {
      const notice = await run(new FormData(formEl));
      setState({ fields: {}, notice: notice || undefined });
      if (notice) formEl.reset();
    } catch (err) {
      if (!(err instanceof ApiRequestError)) return setState({ fields: {}, error: "Something went wrong." });
      const byCode: Record<string, string> = {
        email_taken: "email",
        display_name_taken: "displayName",
        incorrect_password: "currentPassword",
        password_required: "currentPassword",
      };
      const key = byCode[err.code];
      setState(err.fields ? { fields: err.fields } : key ? { fields: { [key]: err.message } } : { fields: {}, error: err.message });
    } finally {
      setBusy(false);
    }
  };
  return { state, busy, submit };
}

export default function SettingsForms({
  email,
  displayName,
  role,
}: {
  email: string;
  displayName: string;
  role: string;
}) {
  const router = useRouter();
  const ready = useHydrated();

  const profile = useAction(async (f) => {
    const body: Record<string, unknown> = {};
    if (f.get("displayName") !== displayName) body.displayName = f.get("displayName");
    if (String(f.get("email")).trim().toLowerCase() !== email) {
      body.email = f.get("email");
      body.currentPassword = f.get("currentPassword");
    }
    if (Object.keys(body).length === 0) return "No changes to save.";
    await apiFetch("/me", { method: "PATCH", body });
    router.refresh();
    return "Profile updated.";
  });

  const password = useAction(async (f) => {
    if (f.get("newPassword") !== f.get("confirm")) {
      throw new ApiRequestError(422, "validation_error", "Passwords don't match.", { confirm: "Passwords don't match." });
    }
    await apiFetch("/me/password", {
      method: "POST",
      body: { currentPassword: f.get("currentPassword"), newPassword: f.get("newPassword") },
    });
    return "Password changed. Your other devices have been signed out.";
  });

  const del = useAction(async (f) => {
    if (f.get("confirm") !== "on") {
      throw new ApiRequestError(422, "validation_error", "Please confirm.", { confirm: "Tick the box to confirm." });
    }
    await apiFetch("/me", { method: "DELETE", body: { password: f.get("password") } });
    router.replace("/");
    router.refresh();
  });

  return (
    <div>
      <h1>Account settings</h1>
      <p style={{ color: "GrayText" }}>
        Signed in as <strong>{displayName}</strong> ({email}) · role: {role}
      </p>

      <form onSubmit={profile.submit} method="post" style={card} noValidate aria-label="Profile">
        <h2 style={{ marginTop: 0 }}>Profile</h2>
        <Field label="Display name" name="displayName" defaultValue={displayName} error={profile.state.fields.displayName} />
        <Field label="Email" name="email" type="email" defaultValue={email} error={profile.state.fields.email} />
        <Field
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          hint="Only needed to change your email."
          error={profile.state.fields.currentPassword}
        />
        <FormError>{profile.state.error}</FormError>
        <FormNotice>{profile.state.notice}</FormNotice>
        <button type="submit" disabled={profile.busy || !ready}>
          Save profile
        </button>
      </form>

      <form onSubmit={password.submit} method="post" style={card} noValidate aria-label="Change password">
        <h2 style={{ marginTop: 0 }}>Change password</h2>
        <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" error={password.state.fields.currentPassword} />
        <Field label="New password" name="newPassword" type="password" autoComplete="new-password" hint="At least 10 characters." error={password.state.fields.newPassword} />
        <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password" error={password.state.fields.confirm} />
        <FormError>{password.state.error}</FormError>
        <FormNotice>{password.state.notice}</FormNotice>
        <button type="submit" disabled={password.busy || !ready}>
          Change password
        </button>
      </form>

      <form onSubmit={del.submit} method="post" style={{ ...card, borderColor: "#d33" }} noValidate aria-label="Delete account">
        <h2 style={{ marginTop: 0 }}>Delete account</h2>
        <p>
          This signs you out everywhere and permanently deletes your projects, uploaded images, gallery submissions
          (including published work), comments and likes, along with other people's comments and likes on your work. It
          can't be undone. See the <Link href="/privacy">privacy policy</Link> for what we keep.
        </p>
        <Field label="Password" name="password" type="password" autoComplete="current-password" error={del.state.fields.password ?? del.state.fields.currentPassword} />
        <label style={{ display: "block", marginBottom: 12 }}>
          <input type="checkbox" name="confirm" /> I understand
        </label>
        {del.state.fields.confirm && <FormError>{del.state.fields.confirm}</FormError>}
        <FormError>{del.state.error}</FormError>
        <button type="submit" disabled={del.busy || !ready}>
          Delete my account
        </button>
      </form>
    </div>
  );
}
