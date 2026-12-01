"use client";

import { useHydrated } from "@/components/form";

/**
 * Buttons stay disabled until the page's scripts have started (see useHydrated). If the scripts
 * never run (blocked by the browser, an extension, or the dev server refusing an unfamiliar host)
 * nothing could say so, because nothing is running. So this notice is part of the server-rendered
 * HTML and is revealed by CSS after a few seconds; once the scripts start, React removes it.
 */
export default function HydrationHint() {
  const ready = useHydrated();
  if (ready) return null;
  return (
    <div className="hydration-hint" role="status" data-testid="hydration-hint">
      This page is still loading its scripts, so buttons may not respond yet. If this stays, reload the page, and make
      sure you opened the site at the address it was started on (for local development,{" "}
      <strong>http://localhost:3000</strong>) and that no browser extension is blocking scripts.
    </div>
  );
}
