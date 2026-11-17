// CSRF defence for cookie-authenticated JSON APIs: SameSite=Lax cookies plus a same-origin check
// on every state-changing request. This replaces the token scheme sketched in the API design
// doc; it needs no client-side token plumbing and relies on browser-enforced headers.

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

interface HeaderReader {
  get(name: string): string | null;
}

export function isSameOriginRequest(headers: HeaderReader, method: string): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true;

  // Modern browsers always send Sec-Fetch-Site, and page scripts cannot forge it.
  const site = headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";

  const origin = headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).host === headers.get("host");
    } catch {
      return false;
    }
  }

  // Neither header: not a browser, so it cannot be riding a victim's cookies cross-site.
  return true;
}
