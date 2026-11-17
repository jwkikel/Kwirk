import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { type ImageStorage, isValidKey } from "./keys";
import { s3StorageFromEnv } from "./s3-storage";

// Where image bytes live. Everything else (access control, quotas, metadata) is in the database;
// the ImageStorage interface only moves bytes, so drivers (local disk, S3-compatible) are
// interchangeable and callers never know which one is in use.

export { type ImageStorage, isValidKey, newStorageKey } from "./keys";

/** Stores files under a directory. For development, tests, and single-server deployments. */
export class LocalDiskStorage implements ImageStorage {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private resolve(key: string): string {
    if (!isValidKey(key)) throw new Error(`Invalid storage key: ${key}`);
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error("Storage key escapes the root");
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const full = this.resolve(key);
    await mkdir(path.dirname(full), { recursive: true });
    // Write to a temp name and rename, so readers never see a half-written file.
    const tmp = `${full}.${randomUUID()}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, full);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.resolve(key));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }
}

let current: ImageStorage | undefined;

/** IMAGE_STORAGE=s3 selects the S3-compatible driver; anything else is local disk. */
export function getStorage(): ImageStorage {
  current ??=
    process.env.IMAGE_STORAGE === "s3"
      ? s3StorageFromEnv()
      : new LocalDiskStorage(process.env.IMAGE_STORAGE_DIR ?? ".data/images");
  return current;
}

/** Swap the storage backend (tests). */
export function setStorage(storage: ImageStorage): void {
  current = storage;
}
