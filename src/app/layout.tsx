import Link from "next/link";
import type { ReactNode } from "react";
import HydrationHint from "@/components/HydrationHint";
import SiteHeader from "@/components/SiteHeader";
import "./globals.css";

export const metadata = { title: "MegaFlair", description: "Decorate images with flair and share them." };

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
