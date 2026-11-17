"use client";

import { useState } from "react";
import { clearGuestDraft } from "@/editor/guest-store";
import { apiFetch } from "@/lib/client-api";

export default function SignOutButton() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await apiFetch("/auth/logout", { method: "POST" });
        } finally {
          // Leave nothing of this person's work behind for the next person on this computer:
          // the on-device draft is deleted, and a full page load discards the editor's
          // in-memory state (a client-side navigation would keep it).
          await clearGuestDraft().catch(() => undefined);
          window.location.assign("/");
        }
      }}
    >
      Sign out
    </button>
  );
}
