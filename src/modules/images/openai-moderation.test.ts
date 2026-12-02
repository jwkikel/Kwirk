import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { createOpenAiScanner } from "./openai-moderation";

const png = () => sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#468" } }).png().toBuffer();
const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

describe("OpenAI moderation scanner", () => {
  it("sends a downsized JPEG with the key, and returns the flagged category names sorted", async () => {
    const fetchMock = vi.fn((_url: string | URL | Request, _init?: RequestInit) =>
      reply({ results: [{ flagged: true, categories: { violence: true, sexual: true, harassment: false } }] }),
    );
    const flags = await createOpenAiScanner("sk-test", fetchMock as unknown as typeof fetch, "https://x.test/m").flags(await png());
    expect(flags).toEqual(["sexual", "violence"]);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://x.test/m");
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    const body = JSON.parse(init!.body as string);
    expect(body.model).toBe("omni-moderation-latest");
    const dataUrl: string = body.input[0].image_url.url;
    expect(dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    const sent = sharp(Buffer.from(dataUrl.split(",")[1]!, "base64"));
    expect((await sent.metadata()).width).toBe(1024); // 2000 wide shrunk to fit
  });

  it("returns an empty list when nothing is flagged", async () => {
    const f = vi.fn(() => reply({ results: [{ flagged: false, categories: { violence: false } }] }));
    expect(await createOpenAiScanner("k", f as unknown as typeof fetch).flags(await png())).toEqual([]);
  });

  it("throws on an HTTP error or an empty response, so callers can fail open", async () => {
    const bad = vi.fn(() => reply({ error: "rate limited" }, 429));
    await expect(createOpenAiScanner("k", bad as unknown as typeof fetch).flags(await png())).rejects.toThrow(/429/);
    const empty = vi.fn(() => reply({ results: [] }));
    await expect(createOpenAiScanner("k", empty as unknown as typeof fetch).flags(await png())).rejects.toThrow(/no result/);
  });
});
