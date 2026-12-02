// Checks that a database restored from a backup is complete and usable. Run it after restoring a
// backup into a scratch database (a "restore drill"), never against production by mistake: it only
// reads, but the point is to test a restore.
//
//   RESTORE_DATABASE_URL=postgres://user:pass@host:5432/scratch node scripts/verify-restore.mjs
//   ... --files                  also check that image files exist for a sample of stored images
//   ... --max-age-hours 36       fail if the newest record is older than this (is the backup recent?)
//
// With --files, the image storage is read from the same environment as the site (IMAGE_STORAGE,
// IMAGE_STORAGE_DIR, or the S3_* settings), so point it at the *restored* file store or bucket.
// Exit code 0: all checks passed (warnings are fine). 1: something is missing or inconsistent.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";

const TABLES = [
  "users",
  "sessions",
  "suspensions",
  "stored_images",
  "assets",
  "projects",
  "submissions",
  "tags",
  "comments",
  "likes",
  "reports",
  "moderation_actions",
];

// ---- evaluation: a pure function over what was read, so it is unit tested without a database ----

/**
 * snapshot: { journalCount, appliedCount, counts: {table: n|null}, admins, approvedWithoutPublishDate,
 *             newestRecord: Date|null, now: Date, maxAgeHours?: number }
 * Returns [{ level: "pass"|"warn"|"fail", text }].
 */
export function evaluate(s) {
  const out = [];
  if (s.appliedCount === s.journalCount) out.push({ level: "pass", text: `All ${s.journalCount} migrations are applied.` });
  else if (s.appliedCount < s.journalCount) out.push({ level: "fail", text: `Only ${s.appliedCount} of ${s.journalCount} migrations are applied: this backup is older than the code, or the restore was cut short. Run npm run db:deploy, then check again.` });
  else out.push({ level: "fail", text: `${s.appliedCount} migrations applied but this code knows ${s.journalCount}: the backup is from a newer version than this code.` });

  const missing = Object.entries(s.counts).filter(([, n]) => n === null).map(([t]) => t);
  if (missing.length > 0) out.push({ level: "fail", text: `Missing tables: ${missing.join(", ")}.` });
  else out.push({ level: "pass", text: `All ${Object.keys(s.counts).length} expected tables exist.` });

  if (!missing.includes("users")) {
    if (s.counts.users === 0) out.push({ level: "fail", text: "The users table is empty. A real backup of a live site is never empty." });
    else if (s.admins === 0) out.push({ level: "warn", text: "No active admin account in this backup." });
    else out.push({ level: "pass", text: `${s.counts.users} users, ${s.admins} active admin(s).` });
  }
  if (s.approvedWithoutPublishDate > 0) out.push({ level: "fail", text: `${s.approvedWithoutPublishDate} approved submission(s) have no publish date (inconsistent data).` });

  if (s.newestRecord) {
    const hours = (s.now.getTime() - s.newestRecord.getTime()) / 3_600_000;
    const text = `The newest record is ${hours < 48 ? `${hours.toFixed(1)} hours` : `${(hours / 24).toFixed(1)} days`} old (${s.newestRecord.toISOString()}).`;
    if (s.maxAgeHours !== undefined && hours > s.maxAgeHours) out.push({ level: "fail", text: `${text} That is older than the ${s.maxAgeHours}-hour limit: the backup is stale.` });
    else out.push({ level: "pass", text });
  } else {
    out.push({ level: "warn", text: "No dated records to judge the backup's age by." });
  }
  return out;
}

/** Image-file check results: `checked` keys sampled, `missing` the ones with no file. */
export function evaluateFiles({ checked, missing }) {
  if (checked === 0) return [{ level: "warn", text: "No stored images to check." }];
  if (missing.length === 0) return [{ level: "pass", text: `All ${checked} sampled image files exist.` }];
  return [{ level: "fail", text: `${missing.length} of ${checked} sampled image files are missing (e.g. ${missing.slice(0, 3).join(", ")}). The files were not restored with the database, or are from a different point in time.` }];
}

// ---- reading the database and the file store ----

async function readSnapshot(sql, journalCount, maxAgeHours) {
  const [applied] = await sql`select count(*)::int as n from drizzle.__drizzle_migrations`.catch(() => [{ n: 0 }]);
  const counts = {};
  for (const t of TABLES) {
    counts[t] = await sql.unsafe(`select count(*)::int as n from "${t}"`).then((r) => r[0].n, () => null);
  }
  const ok = (name) => counts[name] !== null;
  const [{ n: admins }] = ok("users") ? await sql`select count(*)::int as n from users where role = 'admin' and deleted_at is null` : [{ n: 0 }];
  const [{ n: approvedWithoutPublishDate }] = ok("submissions")
    ? await sql`select count(*)::int as n from submissions where status = 'approved' and published_at is null`
    : [{ n: 0 }];
  let newest = null;
  for (const [table, col] of [["users", "created_at"], ["submissions", "submitted_at"], ["comments", "created_at"], ["moderation_actions", "created_at"], ["stored_images", "created_at"]]) {
    if (!ok(table)) continue;
    const [r] = await sql.unsafe(`select max("${col}") as t from "${table}"`);
    if (r.t && (!newest || r.t > newest)) newest = r.t;
  }
  return { journalCount, appliedCount: applied.n, counts, admins, approvedWithoutPublishDate, newestRecord: newest, now: new Date(), maxAgeHours };
}

async function fileExists(env, key) {
  if (env.IMAGE_STORAGE === "s3") {
    const { S3Client, HeadObjectCommand } = await import("@aws-sdk/client-s3");
    const endpoint = env.S3_ENDPOINT || undefined;
    const client = (fileExists.client ??= new S3Client({
      region: env.S3_REGION || "us-east-1",
      endpoint,
      credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
      forcePathStyle: env.S3_FORCE_PATH_STYLE ? env.S3_FORCE_PATH_STYLE === "true" : endpoint !== undefined,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    }));
    const prefix = env.S3_PREFIX ? `${env.S3_PREFIX.replace(/^\/+|\/+$/g, "")}/` : "";
    try {
      await client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: prefix + key }));
      return true;
    } catch (e) {
      if (e?.name === "NotFound" || e?.name === "NoSuchKey" || e?.$metadata?.httpStatusCode === 404) return false;
      throw e; // a permissions or network problem is not "missing"
    }
  }
  try {
    await readFile(join(env.IMAGE_STORAGE_DIR ?? ".data/images", key));
    return true;
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
}

async function sampleFiles(sql, env, sampleSize) {
  // The newest images (most at risk of being missing from an older file backup) plus a random spread.
  const rows = await sql`
    (select storage_key from stored_images order by created_at desc limit ${Math.ceil(sampleSize / 2)})
    union
    (select storage_key from stored_images order by random() limit ${Math.floor(sampleSize / 2)})`;
  const missing = [];
  for (const { storage_key: key } of rows) if (!(await fileExists(env, key))) missing.push(key);
  return { checked: rows.length, missing };
}

// ---- command line ----

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    // production passes real environment variables
  }
  const args = process.argv.slice(2);
  const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const url = process.env.RESTORE_DATABASE_URL;
  if (!url) {
    console.error("Set RESTORE_DATABASE_URL to the restored (scratch) database. DATABASE_URL is not used on purpose.");
    process.exit(2);
  }
  const maxAge = value("--max-age-hours");
  const maxAgeHours = maxAge !== undefined ? Number(maxAge) : undefined;
  if (maxAge !== undefined && !Number.isFinite(maxAgeHours)) {
    console.error("--max-age-hours needs a number.");
    process.exit(2);
  }

  const journal = JSON.parse(await readFile(join("drizzle", "meta", "_journal.json"), "utf8"));
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  let failed = false;
  const print = (heading, items) => {
    console.log(`\n${heading}`);
    for (const { level, text } of items) {
      if (level === "fail") failed = true;
      console.log(`  ${level.toUpperCase()}  ${text}`);
    }
  };
  try {
    const snapshot = await readSnapshot(sql, journal.entries.length, maxAgeHours);
    print("Database", evaluate(snapshot));
    console.log("\nRow counts: " + Object.entries(snapshot.counts).map(([t, n]) => `${t}=${n ?? "MISSING"}`).join(", "));
    if (args.includes("--files")) print("Image files", evaluateFiles(await sampleFiles(sql, process.env, Number(value("--sample") ?? 25))));
  } catch (e) {
    console.error(`\nCould not check the database: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 2;
    await sql.end();
    process.exit(2);
  }
  await sql.end();
  console.log(failed ? "\nThe restore is NOT verified: fix the failures above." : "\nRestore verified.");
  process.exit(failed ? 1 : 0);
}
