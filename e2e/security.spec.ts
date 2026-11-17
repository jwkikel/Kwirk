import { expect, startEditing, test } from "./helpers";

const EXPECTED = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
};

test.describe("security headers", () => {
  test("pages and API responses carry the protective headers, and nothing advertises the framework", async ({ request }) => {
    for (const path of ["/", "/gallery", "/sign-in", "/editor", "/api/v1/health", "/api/v1/assets", "/does-not-exist"]) {
      const res = await request.get(path);
      const h = res.headers();
      for (const [name, value] of Object.entries(EXPECTED)) expect(h[name], `${path} ${name}`).toBe(value);
      expect(h["permissions-policy"], path).toContain("camera=()");
      expect(h["x-powered-by"], path).toBeUndefined();
      const csp = h["content-security-policy"] ?? "";
      expect(csp, path).toContain("default-src 'self'");
      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(csp, path).toContain("object-src 'none'");
      expect(csp, path).toContain("base-uri 'self'");
      expect(csp, path).toContain("form-action 'self'");
      expect(csp, path).not.toMatch(/script-src[^;]*'unsafe-eval'/); // production build
      expect(csp, path).not.toMatch(/\*|https?:/); // nothing is allowed from other origins
      expect(h["strict-transport-security"], path).toContain("max-age=");
    }
  });

  test("image bytes keep their own sandboxing policy, not the page policy", async ({ request }) => {
    // Unknown ids are a 404, but the headers still come from the route's own policy.
    const res = await request.get("/api/v1/images/00000000-0000-4000-8000-000000000000");
    expect(res.status()).toBe(404);
    expect(res.headers()["x-content-type-options"]).toBe("nosniff");
    const csp = res.headers()["content-security-policy"] ?? "(none)";
    expect(csp === "(none)" || /default-src 'none'/.test(csp)).toBe(true);
    expect(csp).not.toContain("'unsafe-inline'");
  });

  test("the health check is no-store and reports ok", async ({ request }) => {
    const res = await request.get("/api/v1/health");
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toContain("no-store");
    expect(await res.json()).toEqual({ ok: true });
  });

  test("the app works under the policy: no violations while browsing, editing and exporting", async ({ page }) => {
    const problems: string[] = [];
    page.on("console", (m) => {
      if (/content security policy|refused to (load|execute|apply|connect)/i.test(m.text())) problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        (window as unknown as { __csp: string[] }).__csp ??= [];
        // Where it came from, so a failure says which script needs fixing.
        (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI} at ${e.sourceFile}:${e.lineNumber}:${e.columnNumber} ${e.sample}`);
      });
    });

    for (const path of ["/", "/gallery", "/sign-in", "/guidelines"]) {
      await page.goto(path);
      await expect(page.locator("h1").first()).toBeVisible();
    }

    // The editor is the most demanding page: canvas, blob URLs, downloads, IndexedDB.
    await startEditing(page);
    await page.getByRole("button", { name: "Add Star stamp" }).click();
    await page.getByLabel("Sepia").check();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /Download/ }).click();
    expect((await download).suggestedFilename()).toMatch(/\.png$/);

    const violations = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
    expect(violations).toEqual([]);
    expect(problems).toEqual([]);
  });

  test("a page can't be framed by another site, and form posts are same-origin only", async ({ request }) => {
    const csp = (await request.get("/")).headers()["content-security-policy"] ?? "";
    expect(csp).toMatch(/frame-ancestors 'none'/);
    expect(csp).toMatch(/form-action 'self'/);
    expect((await request.get("/")).headers()["x-frame-options"]).toBe("DENY");
  });
});
