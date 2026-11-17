import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <p>We couldn't find that page. It may not exist, or it may not be public.</p>
      <p>
        <Link href="/">Home</Link> · <Link href="/gallery">Gallery</Link>
      </p>
    </>
  );
}
