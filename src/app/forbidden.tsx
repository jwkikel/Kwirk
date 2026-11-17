import Link from "next/link";

export default function Forbidden() {
  return (
    <>
      <h1>Forbidden</h1>
      <p>You don't have permission to view this page.</p>
      <Link href="/">Back to home</Link>
    </>
  );
}
