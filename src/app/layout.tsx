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
        <HydrationHint />
      </body>
    </html>
  );
}
