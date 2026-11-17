import { forbidden, redirect } from "next/navigation";
import { type Role, hasRole } from "@/lib/authz";
import { type SessionActor, getActor } from "./current";

/**
 * Page-level guard (server components). Guests are sent to sign in and returned afterwards;
 * signed-in users without the role get a 403. Call at the top of every protected page.
 */
export async function requirePage(role: Role, nextPath: string): Promise<SessionActor> {
  const actor = await getActor();
  if (!actor.user) redirect(`/sign-in?next=${encodeURIComponent(nextPath)}`);
  if (!hasRole(actor.role, role)) forbidden();
  return actor;
}
