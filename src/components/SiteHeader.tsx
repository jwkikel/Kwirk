import Link from "next/link";
import { hasRole } from "@/lib/authz";
import { getActor } from "@/modules/auth/current";
import { isDevConsoleMailer } from "@/modules/auth/mailer";
import SignOutButton from "./SignOutButton";
import VerifyBanner from "./VerifyBanner";

// Role-aware navigation (docs/01-pages-and-navigation.md). Links only; real access control is
// enforced by the pages and API routes themselves.
export default async function SiteHeader() {
  const actor = await getActor();
  const nav = { display: "flex", gap: 16, alignItems: "center", padding: 16, flexWrap: "wrap" } as const;

  return (
    <>
    {actor.user && !actor.emailVerified && <VerifyBanner email={actor.user.email} devMail={isDevConsoleMailer()} />}
    <header style={nav}>
      <Link href="/">Home</Link>
      <Link href="/editor">Editor</Link>
      <Link href="/gallery">Gallery</Link>
      {actor.user && (
        <>
          <Link href="/me/projects">Projects</Link>
          <Link href="/me/submissions">Submissions</Link>
        </>
      )}
      {hasRole(actor.role, "moderator") && <Link href="/mod">Moderation</Link>}
      {hasRole(actor.role, "admin") && <Link href="/admin">Admin</Link>}

      <span style={{ marginLeft: "auto", display: "flex", gap: 12, alignItems: "center" }}>
        {actor.user ? (
          <>
            <Link href="/me/settings" data-testid="header-user">
              {actor.user.displayName}
            </Link>
            <SignOutButton />
          </>
        ) : (
          <Link href="/sign-in">Sign in</Link>
        )}
      </span>
    </header>
    </>
  );
}
