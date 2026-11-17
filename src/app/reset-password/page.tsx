import Link from "next/link";
import ResetPasswordForm from "./ResetPasswordForm";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  if (!token) {
    return (
      <>
        <h1>Reset your password</h1>
        <p>This link is missing its token. Request a new one.</p>
        <Link href="/forgot-password">Send a new reset link</Link>
      </>
    );
  }
  return <ResetPasswordForm token={token} />;
}
