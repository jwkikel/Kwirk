import { randomBytes } from "node:crypto";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { storedImages, users } from "@/db/schema";
import { getStorage, setStorage } from "./storage";
import { newStorageKey } from "./keys";
import { getImageForActor, releaseImages, deleteFiles, saveImage } from "./service";
import { S3Storage, s3StorageFromEnv } from "./s3-storage";

// Needs an S3-compatible server (npm run services:up starts one on :9090).
const ENDPOINT = process.env.TEST_S3_ENDPOINT ?? "http://localhost:9090";
const BUCKET = "megaflair-test";
const env = {
  S3_ENDPOINT: ENDPOINT,
  S3_BUCKET: BUCKET,
  S3_ACCESS_KEY: "test",
  S3_SECRET_KEY: "test",
  S3_REGION: "us-east-1",
};

const raw = new S3Client({
  region: "us-east-1",
  endpoint: ENDPOINT,
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

const prefix = `it-${Date.now()}`;
const storage = s3StorageFromEnv({ ...env, S3_PREFIX: prefix });
const created: string[] = [];
const newKey = (ext: "png" | "jpg" | "webp" = "png") => {
  const k = newStorageKey(ext);
  created.push(k);
  return k;
};

const prior = { ...process.env };
beforeAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});
afterAll(async () => {
  for (const k of created) await storage.delete(k);
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
  process.env = prior;
  setStorage(undefined as never); // forget the S3 driver for any later file
});

describe("S3 storage driver", () => {
  it("round-trips bytes exactly, including binary data", async () => {
    const key = newKey();
    const data = randomBytes(5000);
    await storage.put(key, data);
    expect((await storage.get(key))?.equals(data)).toBe(true);
  });

  it("overwrites, and handles a multi-megabyte object", async () => {
    const key = newKey();
    await storage.put(key, Buffer.from("first"));
    await storage.put(key, Buffer.from("second"));
    expect((await storage.get(key))?.toString()).toBe("second");
    const big = randomBytes(6 * 1024 * 1024);
    const bigKey = newKey("webp");
    await storage.put(bigKey, big);
    expect((await storage.get(bigKey))?.equals(big)).toBe(true);
  });

  it("returns null for a missing object, and deleting one is not an error", async () => {
    const key = newKey();
    expect(await storage.get(key)).toBeNull();
    await expect(storage.delete(key)).resolves.toBeUndefined();
    await storage.put(key, Buffer.from("x"));
    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
    await expect(storage.delete(key)).resolves.toBeUndefined();
  });

  it("rejects keys that are not the shape we generate, before touching the network", async () => {
    for (const bad of ["../x.png", "ab/../../etc.png", "plain.png", "ab/not-a-uuid.png", "/ab/00000000-0000-4000-8000-000000000000.png", ""]) {
      await expect(storage.put(bad, Buffer.from("x")), bad).rejects.toThrow(/Invalid storage key/);
      await expect(storage.get(bad), bad).rejects.toThrow(/Invalid storage key/);
      await expect(storage.delete(bad), bad).rejects.toThrow(/Invalid storage key/);
    }
  });

  it("stores a content type matching the extension, and a long private cache lifetime", async () => {
    const cases = [["png", "image/png"], ["jpg", "image/jpeg"], ["webp", "image/webp"]] as const;
    for (const [ext, type] of cases) {
      const key = newKey(ext);
      await storage.put(key, Buffer.from("x"));
      const head = await raw.send(new HeadObjectCommand({ Bucket: BUCKET, Key: `${prefix}/${key}` }));
      expect(head.ContentType).toBe(type);
      expect(head.CacheControl).toContain("private");
    }
  });

  it("keeps different prefixes apart", async () => {
    const other = s3StorageFromEnv({ ...env, S3_PREFIX: `${prefix}-other/` });
    const key = newKey();
    await storage.put(key, Buffer.from("mine"));
    expect(await other.get(key)).toBeNull();
    await other.put(key, Buffer.from("theirs"));
    expect((await storage.get(key))?.toString()).toBe("mine");
    await other.delete(key);
  });

  it("handles many simultaneous writes and reads", async () => {
    const items = Array.from({ length: 25 }, () => ({ key: newKey(), data: randomBytes(2000) }));
    await Promise.all(items.map((i) => storage.put(i.key, i.data)));
    const read = await Promise.all(items.map((i) => storage.get(i.key)));
    read.forEach((buf, i) => expect(buf?.equals(items[i]!.data)).toBe(true));
  });

  it("fails loudly (not as 'missing') when the bucket doesn't exist or the server is unreachable", async () => {
    const wrongBucket = s3StorageFromEnv({ ...env, S3_BUCKET: "no-such-bucket-here" });
    await expect(wrongBucket.get(newKey())).rejects.toThrow();
    const unreachable = s3StorageFromEnv({ ...env, S3_ENDPOINT: "http://127.0.0.1:6398" });
    await expect(unreachable.get(newKey())).rejects.toThrow();
  });

  it("refuses to start without credentials or a bucket", () => {
    expect(() => s3StorageFromEnv({ S3_BUCKET: "b" })).toThrow(/S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY/);
    expect(() => s3StorageFromEnv({})).toThrow();
  });
});

describe("the image pipeline on S3", () => {
  it("saves, serves to the owner, hides from others, and cleans up the object", async () => {
    process.env.IMAGE_STORAGE = "s3";
    Object.assign(process.env, env, { S3_PREFIX: `${prefix}-pipeline` });
    setStorage(undefined as never);
    const s3 = getStorage();
    expect(s3).toBeInstanceOf(S3Storage);

    const [owner] = await db.insert(users).values({ email: "s3o@example.com", displayName: "s3_owner", passwordHash: "x" }).returning({ id: users.id });
    const [other] = await db.insert(users).values({ email: "s3x@example.com", displayName: "s3_other", passwordHash: "x" }).returning({ id: users.id });
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 20, b: 20 } } }).png().toBuffer();

    const saved = await saveImage(owner!.id, png);
    expect(await s3.get(saved.storageKey)).not.toBeNull(); // really in the bucket

    const asOwner = await getImageForActor({ id: owner!.id, role: "user" }, saved.id);
    expect(asOwner?.data.length).toBeGreaterThan(0);
    expect((await sharp(asOwner!.data).metadata()).width).toBe(64);
    expect(await getImageForActor({ id: other!.id, role: "user" }, saved.id)).toBeNull(); // private
    expect(await getImageForActor({ id: null, role: "guest" }, saved.id)).toBeNull();

    const keys = await db.transaction((tx) => releaseImages(tx, [saved.id]));
    await deleteFiles(keys);
    expect(await s3.get(saved.storageKey)).toBeNull();
    expect(await db.select().from(storedImages).where(eq(storedImages.id, saved.id))).toHaveLength(0);
  });
});
