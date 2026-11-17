"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, FormNotice, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

interface Props {
  userId: string;
  role: "user" | "moderator" | "admin";
  isSelf: boolean;
  deleted: boolean;
  activeSuspensionId: string | null;
}

const DURATIONS = [
  ["", "Until lifted"],
  ["1", "1 day"],
  ["7", "7 days"],
  ["30", "30 days"],
] as const;

/** Role and suspension controls. The server enforces every rule; this only offers what applies. */
export default function AdminUserActions({ userId, role, isSelf, deleted, activeSuspensionId }: Props) {
  const router = useRouter();
  const ready = useHydrated();
  const [newRole, setNewRole] = useState(role);
  const [roleReason, setRoleReason] = useState("");
  const [susReason, setSusReason] = useState("");
  const [days, setDays] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  async function call(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      await fn();
      setDone(message);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiRequestError ? (e.fields?.reason ?? e.fields?.endsAt ?? e.fields?.role ?? e.message) : "Something went wrong.");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  if (deleted) return <p style={{ color: "GrayText" }}>This account has been deleted; there is nothing to change.</p>;

  return (
    <div style={{ display: "grid", gap: 20, maxWidth: 520, margin: "16px 0" }}>
      <form
        method="post"
        aria-label="Change role"
        onSubmit={(e) => {
          e.preventDefault();
          void call(
            () => apiFetch(`/admin/users/${userId}/role`, { method: "PUT", body: { role: newRole, reason: roleReason || null } }),
            "Role updated.",
          );
        }}
        style={{ display: "grid", gap: 6 }}
      >
        <strong>Role</strong>
        {isSelf ? (
          <small style={{ color: "GrayText" }}>You can't change your own role. Ask another admin.</small>
        ) : (
          <>
            <label>
              New role{" "}
              <select value={newRole} onChange={(e) => setNewRole(e.target.value as Props["role"])}>
                <option value="user">user</option>
                <option value="moderator">moderator</option>
                <option value="admin">admin</option>
              </select>
            </label>
            <label>
              Reason (optional){" "}
              <input value={roleReason} onChange={(e) => setRoleReason(e.target.value)} maxLength={500} />
            </label>
            <div>
              <button type="submit" disabled={busy || !ready || newRole === role}>
                Change role
              </button>
            </div>
          </>
        )}
      </form>

      {!isSelf && (
        <section style={{ display: "grid", gap: 6 }}>
          <strong>Suspension</strong>
          {activeSuspensionId ? (
            <div>
              <p style={{ margin: "0 0 6px" }}>This user is suspended: they can read but not post, like, comment, submit, or report.</p>
              <button
                disabled={busy || !ready}
                onClick={() => void call(() => apiFetch(`/admin/users/${userId}/suspensions/${activeSuspensionId}`, { method: "DELETE" }), "Suspension lifted.")}
              >
                Lift suspension
              </button>
            </div>
          ) : (
            <form
              method="post"
              aria-label="Suspend user"
              onSubmit={(e) => {
                e.preventDefault();
                const endsAt = days ? new Date(Date.now() + Number(days) * 86_400_000).toISOString() : null;
                void call(() => apiFetch(`/admin/users/${userId}/suspensions`, { method: "POST", body: { reason: susReason, endsAt } }), "User suspended.");
                setSusReason("");
              }}
              style={{ display: "grid", gap: 6 }}
            >
              <label>
                Reason <input value={susReason} onChange={(e) => setSusReason(e.target.value)} maxLength={500} required />
              </label>
              <label>
                Length{" "}
                <select value={days} onChange={(e) => setDays(e.target.value)}>
                  {DURATIONS.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <button type="submit" disabled={busy || !ready || susReason.trim() === ""}>
                  Suspend
                </button>
              </div>
            </form>
          )}
        </section>
      )}
      <FormNotice>{done}</FormNotice>
      <FormError>{error}</FormError>
    </div>
  );
}
