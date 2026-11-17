import { cookies } from "next/headers";
import type { Actor } from "@/lib/authz";
import { type PublicUser, findSession } from "./sessions";

// `__Host-` pins the cookie to this exact host over HTTPS (no Domain, Path=/). It requires
// `Secure`, so it is only used in production; local development runs on plain http.
const PROD = process.env.NODE_ENV === "production";
export const SESSION_COOKIE = PROD ? "__Host-mf_session" : "mf_session";

export interface SessionActor extends Actor {
  user: PublicUser | null;
  sessionId: string | null;
}

export const GUEST: SessionActor = { id: null, role: "guest", suspended: false, emailVerified: false, user: null, sessionId: null };

/** The signed-in user for this request, or the guest actor. Safe to call from pages and routes. */
export async function getActor(): Promise<SessionActor> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return GUEST;
  const session = await findSession(token);
  if (!session) return GUEST;
  return {
    id: session.user.id,
    role: session.user.role,
    suspended: session.suspended,
    emailVerified: session.user.emailVerified,
    user: session.user,
    sessionId: session.sessionId,
  };
}

export async function getSessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: PROD,
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: PROD,
    path: "/",
    maxAge: 0,
  });
}
