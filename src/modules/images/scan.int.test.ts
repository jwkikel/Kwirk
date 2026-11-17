import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { storedImages, users } from "@/db/schema";
import { type ImageScanner, setScanner } from "./scan";
import { saveImage } from "./service";

const png = (r: number) => sharp({ create: { width: 40, height: 30, channels: 3, background: { r, g: 10, b: 10 } } }).png().toBuffer();
const reject = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { status?: number; code?: string });
let uid = "";
const count = async () => (await db.select().from(storedImages).where(eq(storedImages.ownerId, uid))).length;

beforeAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images CASCADE`);
  [{ id: uid }] = (await db.insert(users).values({ email: "scan@example.com", displayName: "scan_user", passwordHash: "x" }).returning({ id: users.id })) as [{ id: string }];
});
afterEach(() => setScanner(undefined));
afterAll(async () => {
  setScanner(undefined);
  await db.execute(sql`TRUNCATE users, stored_images CASCADE`);
});

describe("image scanning hook", () => {
  it("lets everything through when no scanner is installed", async () => {
    await saveImage(uid, await png(200));
    expect(await count()).toBe(1);
  });

  it("passes the sanitised bytes and the owner to the scanner, and stores what it approves", async () => {
    const seen: Array<{ size: number; owner: string; isPng: boolean }> = [];
    const scanner: ImageScanner = {
      async scan(data, ctx) {
        seen.push({ size: data.length, owner: ctx.ownerId, isPng: data.subarray(1, 4).toString() === "PNG" });
        return { ok: true };
      },
    };
    setScanner(scanner);
    const before = await count();
    const saved = await saveImage(uid, await png(150));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ owner: uid, isPng: true });
    expect(seen[0]!.size).toBe(saved.byteSize); // exactly what is stored, not the raw upload
    expect(await count()).toBe(before + 1);
  });

  it("refuses an image the scanner rejects, and stores nothing", async () => {
    setScanner({ scan: async () => ({ ok: false, reason: "matched a blocklist" }) });
    const before = await count();
    const err = await reject(saveImage(uid, await png(90)));
    expect(err).toMatchObject({ status: 422, code: "image_rejected" });
    expect((err as unknown as Error).message).not.toContain("blocklist"); // the reason isn't leaked to the uploader
    expect(await count()).toBe(before);
  });

  it("fails closed when the scanner itself errors", async () => {
    setScanner({
      scan: async () => {
        throw new Error("scanner offline");
      },
    });
    const before = await count();
    expect(await reject(saveImage(uid, await png(80)))).toMatchObject({ status: 503, code: "scan_unavailable" });
    expect(await count()).toBe(before);
  });

  it("scans every save, including thumbnails and re-saves", async () => {
    let calls = 0;
    setScanner({ scan: async () => (++calls, { ok: true }) });
    await saveImage(uid, await png(70));
    await saveImage(uid, await png(60), { output: "webp", maxDimension: 20, maxBytes: 1_000_000 });
    expect(calls).toBe(2);
  });

  it("doesn't scan input that fails validation before it gets that far", async () => {
    let calls = 0;
    setScanner({ scan: async () => (++calls, { ok: true }) });
    expect(await reject(saveImage(uid, Buffer.from("not an image")))).toMatchObject({ code: "invalid_image" });
    expect(calls).toBe(0);
  });
});
