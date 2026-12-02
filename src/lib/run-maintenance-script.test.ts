import { describe, expect, it, vi } from "vitest";

// The scheduler script is plain Node (no build step), so it is loaded by path rather than imported.
const path = "../../scripts/run-maintenance.mjs";
const { callMaintenance, endpointFor } = (await import(/* @vite-ignore */ path)) as {
  endpointFor: (base: string) => string;
  callMaintenance: (o: {
    base?: string;
    secret?: string;
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    attempts?: number;
  }) => Promise<{ ok: boolean; message: string }>;
};

const SECRET = "s".repeat(32);
const reply = (status: number, body: unknown = {}) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const noSleep = () => Promise.resolve();

describe("endpointFor", () => {
  it("accepts a site address or the full endpoint address", () => {
    expect(endpointFor("https://site.test")).toBe("https://site.test/api/v1/internal/maintenance");
    expect(endpointFor("https://site.test/")).toBe("https://site.test/api/v1/internal/maintenance");
    expect(endpointFor("https://site.test/app/")).toBe("https://site.test/app/api/v1/internal/maintenance");
    expect(endpointFor("https://site.test/api/v1/internal/maintenance")).toBe("https://site.test/api/v1/internal/maintenance");
  });
});

describe("callMaintenance", () => {
  it("POSTs with the bearer secret and reports success", async () => {
    const f = vi.fn((_u: string | URL | Request, _i?: RequestInit) => reply(200, { skipped: false, orphanImages: 2 }));
    const r = await callMaintenance({ base: "https://site.test", secret: SECRET, fetchImpl: f as unknown as typeof fetch, sleep: noSleep });
    expect(r.ok).toBe(true);
    expect(r.message).toContain("orphanImages");
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://site.test/api/v1/internal/maintenance");
    expect(init!.method).toBe("POST");
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${SECRET}`);
  });

  it("treats 'another run holds the lock' as success", async () => {
    const f = vi.fn(() => reply(200, { skipped: true }));
    const r = await callMaintenance({ base: "https://site.test", secret: SECRET, fetchImpl: f as unknown as typeof fetch, sleep: noSleep });
    expect(r).toMatchObject({ ok: true });
    expect(r.message).toMatch(/already in progress/);
  });

  it("fails fast, without retrying, on a wrong secret or a missing endpoint", async () => {
    for (const [status, text] of [[401, /does not match/], [404, /CRON_SECRET/]] as const) {
      const f = vi.fn(() => reply(status));
      const r = await callMaintenance({ base: "https://site.test", secret: SECRET, fetchImpl: f as unknown as typeof fetch, sleep: noSleep });
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(text);
      expect(f).toHaveBeenCalledTimes(1);
    }
  });

  it("retries server errors and network errors, then succeeds or gives up", async () => {
    const sleeps: number[] = [];
    const sleep = (ms: number) => (sleeps.push(ms), Promise.resolve());
    const flaky = vi.fn().mockImplementationOnce(() => reply(503)).mockImplementationOnce(() => Promise.reject(new Error("socket hang up"))).mockImplementation(() => reply(200, {}));
    expect((await callMaintenance({ base: "https://site.test", secret: SECRET, fetchImpl: flaky as unknown as typeof fetch, sleep })).ok).toBe(true);
    expect(flaky).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([5_000, 10_000]);

    const down = vi.fn(() => reply(500));
    const r = await callMaintenance({ base: "https://site.test", secret: SECRET, fetchImpl: down as unknown as typeof fetch, sleep: noSleep });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Failed after 3 attempts \(server error 500\)/);
    expect(down).toHaveBeenCalledTimes(3);
  });

  it("refuses to run without a usable address or secret, and never prints the secret", async () => {
    const f = vi.fn();
    expect((await callMaintenance({ secret: SECRET, fetchImpl: f as unknown as typeof fetch })).message).toMatch(/MAINTENANCE_URL/);
    expect((await callMaintenance({ base: "https://site.test", fetchImpl: f as unknown as typeof fetch })).message).toMatch(/CRON_SECRET/);
    expect((await callMaintenance({ base: "https://site.test", secret: "short", fetchImpl: f as unknown as typeof fetch })).ok).toBe(false);
    expect((await callMaintenance({ base: "not a url", secret: SECRET, fetchImpl: f as unknown as typeof fetch })).message).toMatch(/valid URL/);
    expect(f).not.toHaveBeenCalled();

    const err = vi.fn(() => Promise.reject(new Error("boom")));
    const r = await callMaintenance({ base: "https://site.test", secret: SECRET, fetchImpl: err as unknown as typeof fetch, sleep: noSleep });
    expect(r.message).not.toContain(SECRET);
  });
});
