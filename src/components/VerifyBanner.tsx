"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

/**
 * Shown to signed-in people whose email address isn't confirmed yet. On a development server with
 * no mail configured (`devMail`), no email is sent at all, so the button reveals the link instead.
 */
export default function VerifyBanner({ email, devMail = false }: { email: string; devMail?: boolean }) {
  const router = useRouter();
  const ready = useHydrated();
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState<string>();
  const [devLink, setDevLink] = useState<string>();

  async function request() {
    setState("busy");
    setError(undefined);
    try {
      const res = await apiFetch<{ verified: boolean; devLink?: string }>("/auth/email-verification/request", { method: "POST" });
      if (res.verified) router.refresh();
      setDevLink(res.devLink);
      setState("sent");
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Something went wrong.");
      setState("idle");
    }
  }

  return (
    <div role="status" data-testid="verify-banner" style={{ background: "#fff4d6", color: "#4a3a00", padding: "8px 16px", fontSize: 14 }}>
      {devMail ? (
        <>
          Confirm your email address ({email}) to submit work, comment, like and report.{" "}
          <strong>Development mode: no email is sent.</strong>{" "}
          {devLink ? (
            <a data-testid="dev-verify-link" href={devLink} style={{ color: "#004a99" }}>
              Open the confirmation link
            </a>
          ) : (
            <button disabled={!ready || state === "busy"} onClick={() => void request()}>
              Show the confirmation link
            </button>
          )}{" "}
          <small>(It is also printed in the terminal running the server.)</small>
        </>
      ) : (
        <>
          Confirm your email address ({email}) to submit work, comment, like and report. We sent you a link.{" "}
          {state === "sent" ? (
            <strong data-testid="verify-sent">Sent: check your inbox.</strong>
          ) : (
            <button disabled={!ready || state === "busy"} onClick={() => void request()}>
              Send it again
            </button>
          )}
        </>
      )}
      {error && (
        <span role="alert" data-testid="verify-error" style={{ color: "#a00", marginLeft: 8 }}>
          {error}
        </span>
      )}
    </div>
  );
}
