import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseBody, readCapped, readUpload } from "./request";

const BOUNDARY = "----testboundary";

function multipart(fields: { name: string; filename?: string; data: Uint8Array | string }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const f of fields) {
    const disposition = `form-data; name="${f.name}"${f.filename ? `; filename="${f.filename}"` : ""}`;
    parts.push(enc.encode(`--${BOUNDARY}\r\nContent-Disposition: ${disposition}\r\nContent-Type: application/octet-stream\r\n\r\n`));
    parts.push(typeof f.data === "string" ? enc.encode(f.data) : f.data);
    parts.push(enc.encode("\r\n"));
  }
  parts.push(enc.encode(`--${BOUNDARY}--\r\n`));
  return Buffer.concat(parts);
}

const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request("http://localhost/upload", {
    method: "POST",
    body,
    headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}`, ...headers },
    // @ts-expect-error Node's fetch requires `duplex` for streamed bodies
    duplex: "half",
  });

/** A request body delivered in chunks with no Content-Length, like a chunked upload. */
const streamOf = (chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });

const rejects = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { status?: number; code?: string; fields?: Record<string, string> });

describe("readUpload", () => {
  it("returns the bytes of the 'file' field", async () => {
    const data = Uint8Array.from([1, 2, 3, 4, 5]);
    const out = await readUpload(post(multipart([{ name: "file", filename: "a.png", data }]) as BodyInit), 1000);
    expect([...out]).toEqual([1, 2, 3, 4, 5]);
  });

  it("rejects non-multipart requests with 400", async () => {
    const req = new Request("http://localhost/upload", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect(await rejects(readUpload(req, 1000))).toMatchObject({ status: 400, code: "expected_multipart" });
  });

  it("rejects an upload whose declared Content-Length is too big, without reading it", async () => {
    const req = post(streamOf([new Uint8Array(10)]), { "content-length": String(10_000_000) });
    const err = await rejects(readUpload(req, 1000));
    expect(err).toMatchObject({ status: 413, code: "file_too_large" });
    expect(req.bodyUsed).toBe(false); // refused from the header alone; the body was never consumed
  });

  it("enforces the cap while streaming even with no (or a lying) Content-Length", async () => {
    const big = new Uint8Array(1024 * 1024);
    const chunks = Array.from({ length: 8 }, () => big); // 8 MB streamed against a ~65 KB cap
    const noHeader = await rejects(readUpload(post(streamOf(chunks)), 1000));
    expect(noHeader).toMatchObject({ status: 413, code: "file_too_large" });

    const lying = await rejects(readUpload(post(streamOf(chunks), { "content-length": "100" }), 1000));
    expect(lying).toMatchObject({ status: 413 });
  });

  it("stops reading as soon as the cap is crossed", async () => {
    let produced = 0;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        produced += 1;
        controller.enqueue(chunk);
        if (produced > 1000) controller.close();
      },
    });
    await rejects(readUpload(post(body), 1000));
    expect(produced).toBeLessThan(10); // not the whole 1000-chunk stream
  });

  it("reports a missing 'file' field as a validation error", async () => {
    const err = await rejects(readUpload(post(multipart([{ name: "other", data: "x" }]) as BodyInit), 1000));
    expect(err).toMatchObject({ status: 422, code: "validation_error", fields: { file: expect.any(String) } });
  });

  it("treats a text field named 'file' as missing (only real files count)", async () => {
    const err = await rejects(readUpload(post(multipart([{ name: "file", data: "just text" }]) as BodyInit), 1000));
    expect(err).toMatchObject({ status: 422 });
  });

  it("rejects malformed multipart with 400", async () => {
    const err = await rejects(readUpload(post("this is not multipart at all"), 1000));
    expect(err).toMatchObject({ status: 400 });
  });
});

describe("readCapped", () => {
  it("returns empty for a request with no body", async () => {
    const out = await readCapped(new Request("http://localhost/", { method: "GET" }), 10);
    expect(out.length).toBe(0);
  });
});

describe("parseBody", () => {
  const schema = z.object({ n: z.number() });
  const json = (body: string) => new Request("http://localhost/", { method: "POST", body });

  it("parses valid JSON", async () => {
    expect(await parseBody(json('{"n":1}'), schema)).toEqual({ n: 1 });
  });

  it("reports bad JSON as 400 and invalid fields as 422 with field names", async () => {
    expect(await rejects(parseBody(json("{nope"), schema))).toMatchObject({ status: 400, code: "invalid_json" });
    expect(await rejects(parseBody(json('{"n":"x"}'), schema))).toMatchObject({ status: 422, fields: { n: expect.any(String) } });
  });

  it("measures the limit in bytes, not characters", async () => {
    const body = JSON.stringify({ n: 1, pad: "é".repeat(40) }); // 80 bytes of padding, 40 characters
    expect(await rejects(parseBody(json(body), schema, 60))).toMatchObject({ code: "body_too_large" });
    expect(await parseBody(json(body), schema, 1000)).toEqual({ n: 1 });
  });
});
