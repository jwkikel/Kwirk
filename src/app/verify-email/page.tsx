import Link from "next/link";
import VerifyEmailForm from "./VerifyEmailForm";

export const metadata = { title: "Confirm your email · MegaFlair" };

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  if (!token) {
    return (
      <>
        <h1>Confirm your email</h1>
        <p>This link is missing its token. Sign in and use the banner at the top of the page to send a new one.</p>
        <Link href="/sign-in">Sign in</Link>
      </>
    );
  }
  // The token is confirmed by a button (a POST), never by simply loading this page: mail scanners
  // and link previews open links automatically and would otherwise use the token up.
  return <VerifyEmailForm token={token} />;
}
