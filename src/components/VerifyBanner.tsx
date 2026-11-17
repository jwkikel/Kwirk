"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

/** Shown to signed-in people whose email address isn't confirmed yet. */
export default function VerifyBanner({ email }: { email: string }) {
  const router = useRouter();
  const ready = useHydrated();
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState<string>();

  async function resend() {
    setState("busy");
    setError(undefined);
    try {
      const res = await apiFetch<{ verified: boolean }>("/auth/email-verification/request", { method: "POST" });
      if (res.verified) router.refresh();
      setState("sent");
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Something went wrong.");
      setState("idle");
    }
  }

  return (
    <div role="status" data-testid="verify-banner" style={{ background: "#fff4d6", color: "#4a3a00", padding: "8px 16px", fontSize: 14 }}>
      Confirm your email address ({email}) to submit work, comment, like and report. We sent you a link.{" "}
      {state === "sent" ? (
        <strong data-testid="verify-sent">Sent: check your inbox.</strong>
      ) : (
        <button disabled={!ready || state === "busy"} onClick={() => void resend()}>
          Send it again
        </button>
      )}
      {error && (
        <span role="alert" data-testid="verify-error" style={{ color: "#a00", marginLeft: 8 }}>
          {error}
        </span>
      )}
    </div>
  );
}
