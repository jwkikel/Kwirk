import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { type ImageStorage, isValidKey } from "./keys";

// Image bytes in an S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, Garage, MinIO...).
// The bucket must stay private: images are served through the access-checked /api/v1/images route,
// never by public URL, so unapproved work cannot be reached by guessing or sharing a link.

const CONTENT_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

export interface S3Options {
  bucket: string;
  /** Optional key prefix, so several environments can share one bucket. No leading or trailing slash. */
  prefix?: string;
  client: S3Client;
}

export class S3Storage implements ImageStorage {
  private readonly bucket: string;
  private readonly prefix: string;
  private readonly client: S3Client;

  constructor(options: S3Options) {
    this.bucket = options.bucket;
    this.prefix = options.prefix ? `${options.prefix.replace(/^\/+|\/+$/g, "")}/` : "";
    this.client = options.client;
  }

  /** Same key shape check as the disk driver: a bad row can never address an arbitrary object. */
  private objectKey(key: string): string {
    if (!isValidKey(key)) throw new Error(`Invalid storage key: ${key}`);
    return this.prefix + key;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const ext = key.slice(key.lastIndexOf(".") + 1);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(key),
        Body: data,
        ContentLength: data.length,
        ContentType: CONTENT_TYPES[ext] ?? "application/octet-stream",
        CacheControl: "private, max-age=31536000, immutable", // an id's content never changes
      }),
    );
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }));
      if (!res.Body) return null;
      return Buffer.from(await res.Body.transformToByteArray());
    } catch (e) {
      // Only a missing *object* counts as "not there". A missing bucket (NoSuchBucket) is also a
      // 404 over HTTP, but it means misconfiguration and must surface as an error, not as every
      // image quietly disappearing.
      const err = e as { name?: string };
      if (err.name === "NoSuchKey" || err.name === "NotFound") return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    // S3 reports success for a missing key, which is the idempotence we want.
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }));
  }
}

/** Build the driver from environment variables (see .env.example). */
export function s3StorageFromEnv(env: Record<string, string | undefined> = process.env): S3Storage {
  const bucket = env.S3_BUCKET;
  const accessKeyId = env.S3_ACCESS_KEY;
  const secretAccessKey = env.S3_SECRET_KEY;
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("IMAGE_STORAGE=s3 needs S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY.");
  }
  const endpoint = env.S3_ENDPOINT || undefined;
  return new S3Storage({
    bucket,
    prefix: env.S3_PREFIX,
    client: new S3Client({
      region: env.S3_REGION || "us-east-1",
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
      // Custom endpoints (R2, MinIO, Garage...) generally want path-style URLs; AWS wants virtual-hosted.
      forcePathStyle: env.S3_FORCE_PATH_STYLE ? env.S3_FORCE_PATH_STYLE === "true" : endpoint !== undefined,
      requestChecksumCalculation: "WHEN_REQUIRED", // some S3-compatible stores reject the newer default checksums
      responseChecksumValidation: "WHEN_REQUIRED",
    }),
  });
}
