import { afterEach, describe, expect, it, vi } from "vitest";

// If the dev server doesn't recognise the host a page is opened from, it blocks its own scripts:
// the page never hydrates and every button stays disabled, with no message in the browser.
// These guard the settings that prevent that for the usual alternatives to "localhost".

const load = async () => {
  vi.resetModules();
  return (await import("../next.config")).default;
};

afterEach(() => vi.unstubAllEnvs());

describe("allowedDevOrigins", () => {
  it("always includes 127.0.0.1", async () => {
    vi.stubEnv("DEV_ALLOWED_ORIGINS", "");
    expect((await load()).allowedDevOrigins).toEqual(["127.0.0.1"]);
  });

  it("adds hosts from DEV_ALLOWED_ORIGINS, trimmed, ignoring blanks", async () => {
    vi.stubEnv("DEV_ALLOWED_ORIGINS", " 192.168.1.20 , my-tunnel.example.dev ,, ");
    expect((await load()).allowedDevOrigins).toEqual(["127.0.0.1", "192.168.1.20", "my-tunnel.example.dev"]);
  });
});

describe("security headers", () => {
  it("apply everywhere, and the page policy leaves image bytes to their own stricter policy", async () => {
    const rules = await (await load()).headers!();
    const keys = (r: { headers: { key: string }[] }) => r.headers.map((h) => h.key);
    expect(rules.some((r) => r.source === "/:path*" && keys(r).includes("X-Content-Type-Options"))).toBe(true);
    const csp = rules.find((r) => keys(r).includes("Content-Security-Policy"))!;
    expect(csp.source).toContain("api/v1/images/");
    expect(csp.source).toMatch(/\?!/); // a negative lookahead: images are excluded
  });
});
