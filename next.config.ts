import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// Content-Security-Policy. Everything is same-origin; images may also be blob:/data: (the editor
// exports canvases). Inline scripts are allowed because Next.js's bootstrap scripts are inline and a
// per-request nonce would force every page to be dynamically rendered; the remaining directives
// still stop external script loading, framing, plugin content, and form posts to other sites.
// (A nonce-based policy is a possible hardening step: see docs/05, open question 41.)
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`, // React dev tooling needs eval in development
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isProd ? ["upgrade-insecure-requests"] : []),
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  // Only over HTTPS: browsers ignore it on http, and sending it in development would pin localhost.
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
];

// Hosts other than `localhost` that may load the development server. Next blocks its dev scripts
// for any other host, which leaves pages un-hydrated (buttons dead) with only a note in the server
// log. 127.0.0.1 is the usual alternative; add more (a LAN address, a tunnel name) with
// DEV_ALLOWED_ORIGINS=host1,host2. This has no effect on a production server.
const allowedDevOrigins = [
  "127.0.0.1",
  ...(process.env.DEV_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean),
];

const config: NextConfig = {
  reactStrictMode: true,
  // Lets a second server (the development-mode browser tests) build into its own folder, so it
  // never fights the production build for `.next`.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  allowedDevOrigins,
  poweredByHeader: false,
  // Native modules must stay external to the server bundle.
  serverExternalPackages: ["sharp", "@node-rs/argon2"],
  // Enables forbidden() / unauthorized() so protected pages can return a real 403.
  experimental: { authInterrupts: true },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Image bytes set their own, stricter policy (`default-src 'none'; sandbox`) in the route, so a
      // browser can never run anything from an uploaded file; the page policy must not replace it.
      { source: "/((?!api/v1/images/).*)", headers: [{ key: "Content-Security-Policy", value: csp }] },
    ];
  },
};

export default config;
