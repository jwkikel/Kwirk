import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalDiskStorage, isValidKey, newStorageKey } from "./storage";

let dir: string;
let storage: LocalDiskStorage;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "megaflair-storage-"));
  storage = new LocalDiskStorage(dir);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("keys", () => {
  it("generates valid keys sharded by prefix", () => {
    for (const ext of ["png", "jpg", "webp"] as const) {
      const key = newStorageKey(ext);
      expect(isValidKey(key)).toBe(true);
      expect(key.endsWith(`.${ext}`)).toBe(true);
    }
    expect(newStorageKey("png")).not.toBe(newStorageKey("png"));
  });

  it("rejects anything that is not a generated key, including traversal attempts", () => {
    for (const bad of [
      "../../etc/passwd",
      "ab/../../x.png",
      "/etc/passwd",
      "C:\\Windows\\system.ini",
      "ab/00000000-0000-0000-0000-000000000000.exe",
      "ab/00000000-0000-0000-0000-000000000000.png/../x",
      "00000000-0000-0000-0000-000000000000.png",
      "",
    ]) {
      expect(isValidKey(bad)).toBe(false);
    }
  });
});

describe("LocalDiskStorage", () => {
  it("round-trips bytes", async () => {
    const key = newStorageKey("png");
    const data = Buffer.from([1, 2, 3, 4, 5]);
    await storage.put(key, data);
    expect((await storage.get(key))?.equals(data)).toBe(true);
  });

  it("returns null for missing objects and tolerates deleting them", async () => {
    expect(await storage.get(newStorageKey("webp"))).toBeNull();
    await expect(storage.delete(newStorageKey("webp"))).resolves.toBeUndefined();
  });

  it("deletes objects", async () => {
    const key = newStorageKey("jpg");
    await storage.put(key, Buffer.from("x"));
    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
  });

  it("refuses invalid keys on every operation", async () => {
    await expect(storage.put("../escape.png", Buffer.from("x"))).rejects.toThrow();
    await expect(storage.get("../escape.png")).rejects.toThrow();
    await expect(storage.delete("../escape.png")).rejects.toThrow();
  });

  it("leaves no temp files behind after writes", async () => {
    const key = newStorageKey("png");
    await storage.put(key, Buffer.from("data"));
    const shard = await readdir(path.join(dir, key.slice(0, 2)));
    expect(shard.filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});
