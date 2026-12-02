import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import HydrationHint from "@/components/HydrationHint";
import SiteHeader from "@/components/SiteHeader";
import { SITE_NAME, SITE_TAGLINE } from "@/lib/brand";
import "./globals.css";

// Every page names only itself ("Gallery"); the template adds " · <site name>" to the tab title.
export const metadata: Metadata = {
  title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
  description: SITE_TAGLINE,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SiteHeader />
        <main style={{ padding: 16 }}>{children}</main>
        <footer style={{ padding: "8px 16px 24px", display: "flex", gap: 16 }}>
          <Link href="/guidelines">Guidelines</Link>
          <Link href="/privacy">Privacy</Link>
        </footer>
        <HydrationHint />
      </body>
    </html>
  );
}
