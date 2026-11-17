import { createHash, randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { type Page, test as base, expect } from "@playwright/test";
import postgres from "postgres";
import sharp from "sharp";

try {
  process.loadEnvFile(".env.local");
} catch {
  // rely on the existing environment
}

export const PASSWORD = "correct-horse-battery";

// Shared by every spec file in a worker, so no spec may close it. Idle connections time out
// on their own, which lets the worker exit cleanly.
const sql = postgres(process.env.DATABASE_URL ?? "postgres://megaflair:megaflair@localhost:5432/megaflair", {
  max: 2,
  idle_timeout: 2,
  onnotice: () => undefined,
});
export const db = sql;

const createdIds = new Set<string>();

export interface TestUser {
  email: string;
  displayName: string;
  password: string;
}

let counter = 0;
export function newUser(): TestUser {
  const id = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}${counter++}`;
  return { email: `e2e-${id}@example.test`, displayName: `e2e_${id}`.slice(0, 30), password: PASSWORD };
}

export async function userId(email: string): Promise<string> {
  const [row] = await sql`SELECT id FROM users WHERE lower(email) = ${email.toLowerCase()}`;
  if (!row) throw new Error(`No user ${email}`);
  return row.id as string;
}

export async function setRole(email: string, role: "user" | "moderator" | "admin") {
  await sql`UPDATE users SET role = ${role} WHERE lower(email) = ${email.toLowerCase()}`;
}

/** Insert a reset token we know the plaintext of, standing in for the emailed link. */
export async function insertResetToken(email: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const id = createHash("sha256").update(token).digest("hex");
  await sql`INSERT INTO password_reset_tokens (id, user_id, expires_at)
            VALUES (${id}, ${await userId(email)}, now() + interval '1 hour')`;
  return token;
}

/** Delete users and everything they own, in dependency order, including image files on disk. */
export async function deleteUsersAndData(ids: string[]) {
  if (ids.length === 0) return;
  const owned = await sql`SELECT storage_key FROM stored_images WHERE owner_id = ANY(${ids}::uuid[])`;
  // Social data first (it points at submissions, comments, and users), then the audit trail.
  const subs = sql`SELECT id FROM submissions WHERE author_id = ANY(${ids}::uuid[])`;
  const cmts = sql`SELECT id FROM comments WHERE author_id = ANY(${ids}::uuid[]) OR submission_id IN (${subs})`;
  const reps = sql`SELECT id FROM reports WHERE reporter_id = ANY(${ids}::uuid[])
                   OR submission_id IN (${subs}) OR comment_id IN (${cmts})`;
  await sql`DELETE FROM moderation_actions WHERE actor_id = ANY(${ids}::uuid[]) OR target_id = ANY(${ids}::uuid[])
            OR report_id IN (${reps}) OR target_id IN (${subs}) OR target_id IN (${cmts}) OR target_id IN (${reps})`;
  await sql`DELETE FROM reports WHERE id IN (${reps})`;
  await sql`UPDATE comments SET removed_by = NULL WHERE removed_by = ANY(${ids}::uuid[])`;
  await sql`DELETE FROM comments WHERE id IN (${cmts})`;
  await sql`DELETE FROM likes WHERE user_id = ANY(${ids}::uuid[]) OR submission_id IN (${subs})`;
  await sql`DELETE FROM submissions WHERE author_id = ANY(${ids}::uuid[])`;
  await sql`DELETE FROM projects WHERE owner_id = ANY(${ids}::uuid[])`;
  await sql`DELETE FROM stored_images WHERE owner_id = ANY(${ids}::uuid[])`;
  await sql`DELETE FROM suspensions WHERE user_id = ANY(${ids}::uuid[]) OR imposed_by = ANY(${ids}::uuid[])`;
  await sql`DELETE FROM users WHERE id = ANY(${ids}::uuid[])`;
  // Tags are global, so only sweep our own (they all start with "e2e-") once nothing uses them.
  await sql`DELETE FROM tags t WHERE t.name LIKE 'e2e-%'
            AND NOT EXISTS (SELECT 1 FROM submission_tags st WHERE st.tag_id = t.id)`;
  const dir = process.env.IMAGE_STORAGE_DIR ?? ".data/images";
  await Promise.all(owned.map((r) => rm(path.join(dir, r.storage_key as string), { force: true })));
}

const createdAssetIds = new Set<string>();

/** A catalogue row of our own, so tests never retire or rename the real built-in assets. */
export async function insertTestAsset(kind: "stamp" | "effect" = "stamp"): Promise<{ id: string; name: string }> {
  const name = `e2e-${randomBytes(4).toString("hex")}`;
  const [row] = await sql`INSERT INTO assets (kind, name, category) VALUES (${kind}, ${name}, 'e2e') RETURNING id`;
  createdAssetIds.add(row!.id as string);
  return { id: row!.id as string, name };
}

export async function cleanup() {
  const ids = [...createdIds];
  createdIds.clear();
  await deleteUsersAndData(ids);

  const assetIds = [...createdAssetIds];
  createdAssetIds.clear();
  if (assetIds.length > 0) {
    await sql`DELETE FROM moderation_actions WHERE target_id = ANY(${assetIds}::uuid[])`;
    await sql`DELETE FROM assets WHERE id = ANY(${assetIds}::uuid[])`;
  }
}

/** Insert a verification token we know the plaintext of, standing in for the emailed link. */
export async function insertVerificationToken(email: string, expiresInMs = 3600_000): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const id = createHash("sha256").update(token).digest("hex");
  const [u] = await sql`SELECT id, email FROM users WHERE lower(email) = ${email.toLowerCase()}`;
  if (!u) throw new Error(`No user ${email}`);
  await sql`INSERT INTO email_verification_tokens (id, user_id, email, expires_at)
            VALUES (${id}, ${u.id}, ${u.email}, now() + ${expiresInMs / 1000} * interval '1 second')`;
  return token;
}

export const isVerified = async (email: string) =>
  (await sql`SELECT email_verified_at FROM users WHERE lower(email) = ${email.toLowerCase()}`)[0]?.email_verified_at != null;

/**
 * Register through the real UI and leave the page signed in. The address is then marked verified
 * (as if the person had clicked the emailed link) so tests can use public features; pass
 * `{ verify: false }` to stay unverified.
 */
export async function signUp(page: Page, user: TestUser, next = "/", opts: { verify?: boolean } = {}) {
  await page.goto(`/sign-in?mode=signup&next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Display name").fill(user.displayName);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Create account" }).click();
  try {
    await expect(page.getByTestId("header-user")).toHaveText(user.displayName);
  } finally {
    // Track the account even if the assertion failed, so a failing test still cleans up.
    const [row] = await sql`SELECT id FROM users WHERE lower(email) = ${user.email.toLowerCase()}`;
    if (row) createdIds.add(row.id as string);
  }
  if (opts.verify !== false) await sql`UPDATE users SET email_verified_at = now() WHERE lower(email) = ${user.email.toLowerCase()}`;
}

export async function signIn(page: Page, user: TestUser, next = "/") {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

export const track = async (email: string) => void createdIds.add(await userId(email));

export const IMG_W = 1200;
export const IMG_H = 800;

/** A solid pure-red PNG: easy to recognise, and effects are easy to detect in exported pixels. */
export const redPng = (w = IMG_W, h = IMG_H) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 255, g: 0, b: 0 } } })
    .png()
    .toBuffer();

/** Open the editor and load an image through the real file input. */
export async function startEditing(page: Page, buffer?: Buffer) {
  await page.goto("/editor");
  await page.getByTestId("file-input").setInputFiles({
    name: "red.png",
    mimeType: "image/png",
    buffer: buffer ?? (await redPng()),
  });
  await expect(page.locator("[data-testid=canvas-area] canvas").first()).toBeVisible();
}

export const saveStatus = (page: Page) => page.getByTestId("save-status");
export const layerButtons = (page: Page) => page.getByRole("button", { name: "Delete layer" });
export const saveButton = (page: Page) => page.getByRole("button", { name: "Save", exact: true });

export const projectIdOf = (page: Page) => new URL(page.url()).searchParams.get("project");

/** Load an image, add a star and sepia, name the project, and save it. Returns the project id. */
export async function saveNewProject(page: Page, name = "Holiday") {
  await startEditing(page);
  await page.getByRole("button", { name: "Add Star stamp" }).click();
  await page.getByLabel("Sepia").check();
  await page.getByLabel("Project name").fill(name);
  await saveButton(page).click();
  await expect(saveStatus(page)).toHaveText("All changes saved");
  await expect(page).toHaveURL(/\/editor\?project=/);
  return projectIdOf(page)!;
}

/** A tag that is unique to one test, so parallel tests never see each other's work in listings. */
export const uniqueTag = () => `e2e-${randomBytes(4).toString("hex")}`;

export type SubmissionStatus = "pending" | "approved" | "rejected" | "withdrawn" | "unpublished";

/** Stand in for a moderator (moderation itself is not built yet). */
export async function approve(submissionId: string, opts: { at?: Date; likes?: number } = {}) {
  await sql`UPDATE submissions SET status = 'approved', published_at = ${opts.at ?? new Date()},
            like_count = ${opts.likes ?? 0} WHERE id = ${submissionId}`;
}

export async function setSubmissionStatus(submissionId: string, status: SubmissionStatus, reason: string | null = null) {
  await sql`UPDATE submissions SET status = ${status}, status_reason = ${reason} WHERE id = ${submissionId}`;
}

/** As the signed-in page's user: upload an image, make a project, and submit it. Returns the submission id. */
export async function submitViaApi(page: Page, title: string, opts: { tags?: string[] } = {}): Promise<string> {
  const up = await page.request.post("/api/v1/me/images", {
    multipart: { file: { name: "a.png", mimeType: "image/png", buffer: await redPng(300, 200) } },
  });
  expect(up.status()).toBe(201);
  const image = (await up.json()).image as { id: string };
  const doc = { schemaVersion: 1, canvas: { width: 300, height: 200 }, layers: [], effects: [] };
  const proj = await page.request.post("/api/v1/me/projects", { data: { name: title, sourceImageId: image.id, document: doc } });
  expect(proj.status()).toBe(201);
  const projectId = ((await proj.json()).project as { id: string }).id;
  const res = await page.request.post(`/api/v1/me/projects/${projectId}/submissions`, {
    multipart: {
      file: { name: "s.png", mimeType: "image/png", buffer: await redPng(300, 200) },
      title,
      description: "",
      tags: JSON.stringify(opts.tags ?? []),
      guidelinesAccepted: "true",
    },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()).submission as { id: string }).id;
}

/** The most recent submission by this account, optionally filtered by title. */
export async function submissionIdFor(email: string, title?: string): Promise<string> {
  const uid = await userId(email);
  const rows = title
    ? await sql`SELECT id FROM submissions WHERE author_id = ${uid} AND title = ${title} ORDER BY submitted_at DESC LIMIT 1`
    : await sql`SELECT id FROM submissions WHERE author_id = ${uid} ORDER BY submitted_at DESC LIMIT 1`;
  if (!rows[0]) throw new Error(`No submission for ${email}`);
  return rows[0].id as string;
}

/** With a saved project open in the editor: submit it to the gallery through the real dialog. */
export async function submitThroughUi(page: Page, opts: { title: string; description?: string; tags?: string[] }) {
  await page.getByRole("button", { name: "Submit to gallery" }).click();
  const dialog = page.getByRole("dialog", { name: "Submit to the gallery" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Title").fill(opts.title);
  if (opts.description) await dialog.getByLabel("Description (optional)").fill(opts.description);
  if (opts.tags) await dialog.getByLabel("Tags (optional)").fill(opts.tags.join(", "));
  await dialog.getByRole("checkbox", { name: /content guidelines/ }).check();
  await dialog.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page).toHaveURL(/\/me\/submissions$/, { timeout: 15_000 });
}

/**
 * Every test gets its own client IP (via X-Forwarded-For), so the real rate limiter stays on
 * without tests interfering with each other.
 */
export const test = base.extend<{ ip: string }>({
  ip: async ({}, use) => {
    const n = () => Math.floor(Math.random() * 250) + 1;
    await use(`10.${n()}.${n()}.${n()}`);
  },
  context: async ({ browser, ip }, use) => {
    const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    await use(context);
    await context.close();
  },
});

export { expect };
