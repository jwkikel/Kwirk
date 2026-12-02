import { randomBytes } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import sharp from "sharp";
import { SITE_NAME, titleFor } from "../src/lib/brand";
import { BACKUP_RETENTION_TEXT } from "../src/lib/retention";
import {
  IMG_W,
  approve,
  cleanup,
  db,
  expect,
  newUser,
  redPng,
  saveNewProject,
  saveStatus,
  setRole,
  setSubmissionStatus,
  signUp,
  startEditing,
  submissionIdFor,
  submitThroughUi,
  test,
  uniqueTag,
  userId,
} from "./helpers";

test.afterEach(async () => {
  await cleanup();
});

const guestContext = (browser: Browser, ip: string) => browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
const imageLoaded = (img: ReturnType<Page["locator"]>) =>
  img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0);

async function uploadViaApi(page: Page, w = 300, h = 200) {
  const res = await page.request.post("/api/v1/me/images", {
    multipart: { file: { name: "a.png", mimeType: "image/png", buffer: await redPng(w, h) } },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).image as { id: string; url: string };
}

async function createProjectViaApi(page: Page, w = 300, h = 200) {
  const image = await uploadViaApi(page, w, h);
  const doc = { schemaVersion: 1, canvas: { width: w, height: h }, layers: [], effects: [] };
  const res = await page.request.post("/api/v1/me/projects", { data: { name: "api", sourceImageId: image.id, document: doc } });
  expect(res.status()).toBe(201);
  return (await res.json()).project as { id: string };
}

/** Submit through the API with the given text fields (defaults are valid). */
function submitViaApi(
  page: Page,
  projectId: string,
  over: { file?: { name: string; mimeType: string; buffer: Buffer }; fields?: Record<string, string>; headers?: Record<string, string> } = {},
) {
  return redPng(300, 200).then((buffer) =>
    page.request.post(`/api/v1/me/projects/${projectId}/submissions`, {
      headers: over.headers,
      multipart: {
        file: over.file ?? { name: "s.png", mimeType: "image/png", buffer },
        ...{ title: "API piece", description: "", tags: "[]", guidelinesAccepted: "true", ...over.fields },
      },
    }),
  );
}

test.describe("submitting from the editor", () => {
  test("the full journey: submit, wait in private, get approved, appear publicly, get unpublished", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);
    const tag = uniqueTag();
    // Typed with capitals and a space, to check the server normalises it to "<tag2>-sky".
    const tag2 = uniqueTag();
    const spacedTag = `${tag2.toUpperCase()} Sky`;
    const normalised = `${tag2}-sky`;
    await saveNewProject(page, "Sunset");

    // The dialog refuses to submit until the guidelines are accepted.
    await page.getByRole("button", { name: "Submit to gallery" }).click();
    const dialog = page.getByRole("dialog", { name: "Submit to the gallery" });
    await dialog.getByLabel("Title").fill("Golden hour");
    await dialog.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(dialog.getByText("You must accept the content guidelines.")).toBeVisible();
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("Description (optional)").fill("A warm sky");
    await dialog.getByLabel("Tags (optional)").fill(`${tag}, ${spacedTag}`);
    await dialog.getByRole("checkbox", { name: /content guidelines/ }).check();
    await dialog.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(page).toHaveURL(/\/me\/submissions$/, { timeout: 15_000 });

    // It is listed as pending, with a thumbnail that loads.
    const row = page.getByTestId("submission-row");
    await expect(row).toHaveCount(1);
    await expect(row.getByRole("heading", { name: "Golden hour" })).toBeVisible();
    await expect(row.getByTestId("status-badge")).toHaveText("Pending review");
    await expect.poll(() => imageLoaded(row.getByRole("img"))).toBe(true);

    // The private preview works for the author.
    const id = await submissionIdFor(u.email);
    await row.getByRole("link", { name: "Preview" }).click();
    await expect(page).toHaveURL(new RegExp(`/me/submissions/${id}$`));
    await expect(page.getByRole("heading", { name: "Golden hour" })).toBeVisible();
    await expect(page.getByTestId("private-notice")).toContainText("Only you and our moderators");
    await expect.poll(() => imageLoaded(page.getByRole("img", { name: "Golden hour" }))).toBe(true);
    await expect(page.getByText(`#${normalised}`)).toBeVisible(); // the tag was normalised

    // Nobody else can see it: not the page, not the API, not the image bytes.
    const [snap] = await db`SELECT snapshot_image_id AS s, thumbnail_image_id AS t FROM submissions WHERE id = ${id}`;
    const guest = await guestContext(browser, ip);
    const gp = await guest.newPage();
    expect((await gp.goto(`/gallery/${id}`))?.status()).toBe(404);
    await expect(gp.getByRole("heading", { name: "Page not found" })).toBeVisible();
    expect((await guest.request.get(`/api/v1/gallery/${id}`)).status()).toBe(404);
    expect((await guest.request.get(`/api/v1/images/${snap!.s}`)).status()).toBe(404);
    expect((await guest.request.get(`/api/v1/images/${snap!.t}`)).status()).toBe(404);
    await gp.goto(`/gallery?tag=${tag}`);
    await expect(gp.getByTestId("gallery-empty")).toBeVisible();

    // A moderator approves it (simulated: moderation is not built yet).
    await approve(id);

    await gp.goto(`/gallery?tag=${tag}`);
    const card = gp.getByTestId("gallery-card");
    await expect(card).toHaveCount(1);
    await card.scrollIntoViewIfNeeded();
    await expect.poll(() => imageLoaded(card.getByRole("img"))).toBe(true);

    // The grid uses the small WebP, the page uses the full snapshot; both are public and cacheable.
    const thumb = await guest.request.get(`/api/v1/images/${snap!.t}`);
    expect(thumb.status()).toBe(200);
    expect(thumb.headers()["content-type"]).toBe("image/webp");
    expect(thumb.headers()["cache-control"]).toContain("public");
    const meta = await sharp(await thumb.body()).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(480);
    const full = await guest.request.get(`/api/v1/images/${snap!.s}`);
    expect((await sharp(await full.body()).metadata()).width).toBe(IMG_W);

    await card.getByRole("link", { name: /Golden hour/ }).first().click();
    await expect(gp).toHaveURL(new RegExp(`/gallery/${id}$`));
    await expect(gp).toHaveTitle(titleFor("Golden hour"));
    await expect(gp.getByRole("heading", { name: "Golden hour" })).toBeVisible();
    await expect(gp.getByText("A warm sky")).toBeVisible();
    await expect(gp.getByTestId("item-tags").getByRole("link")).toHaveText(
      [tag, normalised].sort().map((t) => `#${t}`), // tags are listed alphabetically
    );

    // The author's profile lists it, and the tag link filters the gallery.
    await gp.getByRole("link", { name: u.displayName }).click();
    await expect(gp.getByRole("heading", { name: u.displayName })).toBeVisible();
    await expect(gp.getByText("1 piece in the gallery")).toBeVisible();
    await expect(gp.getByTestId("gallery-card")).toHaveCount(1);
    await gp.goBack();
    await gp.getByRole("link", { name: `#${tag}` }).click();
    await expect(gp).toHaveURL(new RegExp(`/gallery\\?tag=${tag}`));
    await expect(gp.getByTestId("tag-filter")).toContainText(tag);

    // Unpublishing makes it disappear everywhere public, but the author keeps it.
    await setSubmissionStatus(id, "unpublished", "Reported and removed");
    expect((await gp.goto(`/gallery/${id}`))?.status()).toBe(404);
    await gp.goto(`/gallery?tag=${tag}`);
    await expect(gp.getByTestId("gallery-empty")).toBeVisible();
    expect((await guest.request.get(`/api/v1/images/${snap!.s}`)).status()).toBe(404);
    expect((await gp.goto(`/users/${await userId(u.email)}`))?.status()).toBe(404); // no public work left

    await page.goto("/me/submissions");
    await expect(page.getByTestId("status-badge")).toHaveText("Unpublished");
    await expect(page.getByTestId("status-reason")).toContainText("Reported and removed");
    await guest.close();
  });

  test("checks the fields before submitting and creates nothing when they are wrong", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    await saveNewProject(page);
    await page.getByRole("button", { name: "Submit to gallery" }).click();
    const dialog = page.getByRole("dialog", { name: "Submit to the gallery" });
    const submit = dialog.getByRole("button", { name: "Submit", exact: true });
    await dialog.getByRole("checkbox", { name: /content guidelines/ }).check();

    await dialog.getByLabel("Title").fill("");
    await submit.click();
    await expect(dialog.getByText("Enter a title.")).toBeVisible();

    await dialog.getByLabel("Title").fill("Fine title");
    await dialog.getByLabel("Tags (optional)").fill("one, two, three, four, five, six");
    await submit.click();
    await expect(dialog.getByText("Use at most 5 tags.")).toBeVisible();

    await dialog.getByLabel("Tags (optional)").fill("a");
    await submit.click();
    await expect(dialog.getByText("Tags must be 2 to 24 letters, numbers, or hyphens.")).toBeVisible();

    expect(await db`SELECT 1 FROM submissions WHERE author_id = ${await userId(u.email)}`).toHaveLength(0);
  });

  test("saves unsaved changes before submitting, so the saved project matches what is reviewed", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    const projectId = await saveNewProject(page);
    await page.getByRole("button", { name: "Add Crown stamp" }).click();
    await expect(saveStatus(page)).toHaveText("Unsaved changes");

    await submitThroughUi(page, { title: "With a crown" });

    const [row] = await db`SELECT jsonb_array_length(document->'layers') AS layers FROM projects WHERE id = ${projectId}`;
    expect(row?.layers).toBe(2); // the crown was saved first
    expect(await db`SELECT 1 FROM submissions WHERE author_id = ${await userId(u.email)}`).toHaveLength(1);
  });

  test("submitting an unsaved new image saves it as a project first", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    await startEditing(page);
    await page.getByRole("button", { name: "Add Star stamp" }).click();
    await submitThroughUi(page, { title: "Straight from the editor" });
    expect(await db`SELECT 1 FROM projects WHERE owner_id = ${await userId(u.email)}`).toHaveLength(1);
  });

  test("the dialog closes with Escape and is labelled for assistive technology", async ({ page }) => {
    await signUp(page, newUser());
    await saveNewProject(page);
    await page.getByRole("button", { name: "Submit to gallery" }).click();
    const dialog = page.getByRole("dialog", { name: "Submit to the gallery" });
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((d: HTMLDialogElement) => d.matches(":modal"))).toBe(true); // focus trapped, page inert
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Submit to gallery" })).toBeVisible();
  });

  test("a second submission for the same project is refused while the first is pending", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    const projectId = await saveNewProject(page);
    await submitThroughUi(page, { title: "First" });

    await page.goto(`/editor?project=${projectId}`);
    await page.getByRole("button", { name: "Submit to gallery" }).click();
    const dialog = page.getByRole("dialog", { name: "Submit to the gallery" });
    await dialog.getByLabel("Title").fill("Second");
    await dialog.getByRole("checkbox", { name: /content guidelines/ }).check();
    await dialog.getByRole("button", { name: "Submit", exact: true }).click();

    await expect(dialog.getByTestId("form-error")).toContainText("already has a submission waiting for review");
    await expect(dialog.getByRole("link", { name: "Go to My Submissions" })).toBeVisible();
    expect(await db`SELECT 1 FROM submissions WHERE author_id = ${await userId(u.email)}`).toHaveLength(1);
  });
});

test.describe("managing submissions", () => {
  test("a pending submission can be withdrawn, after which the project can be submitted again", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    const projectId = await saveNewProject(page);
    await submitThroughUi(page, { title: "Changed my mind" });

    const row = page.getByTestId("submission-row");
    await row.getByRole("button", { name: "Withdraw" }).click();
    await expect(row).toContainText("Withdraw this submission?");
    await row.getByRole("button", { name: "Keep" }).click();
    await expect(row.getByTestId("status-badge")).toHaveText("Pending review"); // cancelled

    await row.getByRole("button", { name: "Withdraw" }).click();
    await row.getByRole("button", { name: "Yes, withdraw" }).click();
    await expect(row.getByTestId("status-badge")).toHaveText("Withdrawn");
    await expect(row.getByRole("button", { name: "Withdraw" })).toHaveCount(0);

    await row.getByRole("link", { name: "Edit and resubmit" }).click();
    await expect(page).toHaveURL(new RegExp(`/editor\\?project=${projectId}`));
    await submitThroughUi(page, { title: "Second attempt" });
    await expect(page.getByTestId("submission-row")).toHaveCount(2);
    await expect(page.getByTestId("status-badge").first()).toHaveText("Pending review");
  });

  test("a rejected submission shows its reason and can be edited and resubmitted", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    const projectId = await saveNewProject(page);
    await submitThroughUi(page, { title: "Needs work" });
    const id = await submissionIdFor(u.email);
    await setSubmissionStatus(id, "rejected", "Please use a clearer image");

    await page.goto("/me/submissions");
    const row = page.getByTestId("submission-row");
    await expect(row.getByTestId("status-badge")).toHaveText("Rejected");
    await expect(row.getByTestId("status-reason")).toContainText("Please use a clearer image");
    await expect(row.getByRole("button", { name: "Withdraw" })).toHaveCount(0);

    await row.getByRole("link", { name: "Edit and resubmit" }).click();
    await expect(page).toHaveURL(new RegExp(`/editor\\?project=${projectId}`));
    await page.getByRole("button", { name: "Add Crown stamp" }).click();
    await submitThroughUi(page, { title: "Improved" });
    await expect(page.getByTestId("submission-row")).toHaveCount(2);
  });

  test("an approved submission links to its public page", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    await saveNewProject(page);
    await submitThroughUi(page, { title: "Now public" });
    const id = await submissionIdFor(u.email);
    await approve(id);
    await page.goto("/me/submissions");
    await page.getByRole("link", { name: "View in gallery" }).click();
    await expect(page).toHaveURL(new RegExp(`/gallery/${id}$`));
  });

  test("a submission survives its project being deleted, with no way to edit it", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    const projectId = await saveNewProject(page);
    await submitThroughUi(page, { title: "Orphaned" });
    const id = await submissionIdFor(u.email);
    await setSubmissionStatus(id, "rejected", "no");
    expect((await page.request.delete(`/api/v1/me/projects/${projectId}`)).status()).toBe(204);

    await page.goto("/me/submissions");
    await expect(page.getByTestId("submission-row")).toContainText("its project was deleted");
    await expect(page.getByRole("link", { name: "Edit and resubmit" })).toHaveCount(0);
    await page.getByRole("link", { name: "Preview" }).click();
    await expect.poll(() => imageLoaded(page.getByRole("img", { name: "Orphaned" }))).toBe(true);
  });

  test("shows an empty state, and guests are sent to sign in", async ({ page, context }) => {
    await signUp(page, newUser());
    await page.goto("/me/submissions");
    await expect(page.getByTestId("no-submissions")).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    await context.clearCookies();
    await page.goto("/me/submissions");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fme%2Fsubmissions/);
  });
});

test.describe("privacy between users", () => {
  test("another user cannot see, preview, or withdraw someone's submission", async ({ page, browser, ip }) => {
    const owner = newUser();
    await signUp(page, owner);
    await saveNewProject(page);
    await submitThroughUi(page, { title: "Private for now" });
    const id = await submissionIdFor(owner.email);
    const [img] = await db`SELECT snapshot_image_id AS s FROM submissions WHERE id = ${id}`;

    const ctx = await guestContext(browser, ip);
    const other = await ctx.newPage();
    await signUp(other, newUser());

    expect((await other.goto(`/me/submissions/${id}`))?.status()).toBe(404);
    expect((await other.request.get(`/api/v1/me/submissions/${id}`)).status()).toBe(404);
    expect((await other.request.post(`/api/v1/me/submissions/${id}/withdraw`)).status()).toBe(404);
    expect((await other.request.get(`/api/v1/images/${img!.s}`)).status()).toBe(404);
    expect((await (await other.request.get("/api/v1/me/submissions")).json()).items).toHaveLength(0);
    expect((await other.goto(`/gallery/${id}`))?.status()).toBe(404);

    // Still pending for the owner.
    expect((await (await page.request.get(`/api/v1/me/submissions/${id}`)).json()).submission.status).toBe("pending");
    await ctx.close();
  });

  test("a moderator can open a pending snapshot to review it, but not private source images", async ({ page, browser, ip }) => {
    const owner = newUser();
    await signUp(page, owner);
    const projectId = await saveNewProject(page);
    await submitThroughUi(page, { title: "For review" });
    const id = await submissionIdFor(owner.email);
    const [row] = await db`SELECT snapshot_image_id AS s, thumbnail_image_id AS t FROM submissions WHERE id = ${id}`;
    const { project } = await (await page.request.get(`/api/v1/me/projects/${projectId}`)).json();

    const ctx = await guestContext(browser, ip);
    const mod = await ctx.newPage();
    const m = newUser();
    await signUp(mod, m);
    await setRole(m.email, "moderator");

    for (const imgId of [row!.s, row!.t]) {
      const res = await mod.request.get(`/api/v1/images/${imgId}`);
      expect(res.status()).toBe(200);
      expect(res.headers()["cache-control"]).toContain("private");
    }
    expect((await mod.request.get(project.sourceImageUrl)).status()).toBe(404); // not the author's private source
    await ctx.close();
  });
});

test.describe("the submission API", () => {
  test("requires sign-in and refuses cross-site requests", async ({ page, request }) => {
    expect((await request.post("/api/v1/me/projects/00000000-0000-4000-8000-000000000001/submissions")).status()).toBe(401);
    expect((await request.get("/api/v1/me/submissions")).status()).toBe(401);

    await signUp(page, newUser());
    const project = await createProjectViaApi(page);
    const cross = await submitViaApi(page, project.id, { headers: { "sec-fetch-site": "cross-site" } });
    expect(cross.status()).toBe(403);
    expect((await page.request.get("/api/v1/me/submissions")).status()).toBe(200);
    expect((await (await page.request.get("/api/v1/me/submissions")).json()).items).toHaveLength(0); // nothing created
  });

  test("validates every field and reports problems per field", async ({ page }) => {
    await signUp(page, newUser());
    const project = await createProjectViaApi(page);
    const post = (fields: Record<string, string>) => submitViaApi(page, project.id, { fields });

    const noTitle = await post({ title: "  " });
    expect(noTitle.status()).toBe(422);
    expect((await noTitle.json()).error.fields.title).toBeDefined();

    const noConsent = await post({ guidelinesAccepted: "false" });
    expect(noConsent.status()).toBe(422);
    expect((await noConsent.json()).error.fields.guidelinesAccepted).toBeDefined();

    expect((await post({ guidelinesAccepted: "yes" })).status()).toBe(422);
    expect((await post({ title: "x".repeat(81) })).status()).toBe(422);
    expect((await post({ description: "x".repeat(501) })).status()).toBe(422);
    expect((await post({ tags: "{not json" })).status()).toBe(422);
    expect((await post({ tags: JSON.stringify(["a"]) })).status()).toBe(422);
    expect((await post({ tags: JSON.stringify(Array.from({ length: 6 }, (_, i) => `tag-${i}`)) })).status()).toBe(422);
    expect((await post({ tags: JSON.stringify([{ evil: true }]) })).status()).toBe(422);

    expect((await (await page.request.get("/api/v1/me/submissions")).json()).items).toHaveLength(0);
  });

  // Separate from the test above: each attempt counts against the 10-per-hour submit limit,
  // which is checked before validation.
  test("rejects requests that are not a multipart upload, or have no file", async ({ page }) => {
    await signUp(page, newUser());
    const project = await createProjectViaApi(page);

    const missingFile = await page.request.post(`/api/v1/me/projects/${project.id}/submissions`, {
      multipart: { title: "No image", guidelinesAccepted: "true" },
    });
    expect(missingFile.status()).toBe(422);
    expect((await missingFile.json()).error.fields.file).toBeDefined();

    const json = await page.request.post(`/api/v1/me/projects/${project.id}/submissions`, { data: { title: "x" } });
    expect(json.status()).toBe(400);
    expect((await json.json()).error.code).toBe("expected_multipart");

    expect((await (await page.request.get("/api/v1/me/submissions")).json()).items).toHaveLength(0);
  });

  test("judges the snapshot by its bytes, and re-encodes what it keeps", async ({ page }) => {
    await signUp(page, newUser());
    const project = await createProjectViaApi(page);

    const fake = await submitViaApi(page, project.id, {
      file: { name: "snap.png", mimeType: "image/png", buffer: Buffer.from("this is not a picture") },
    });
    expect(fake.status()).toBe(422);
    expect((await fake.json()).error.code).toBe("invalid_image");

    const big = await submitViaApi(page, project.id, {
      file: { name: "snap.png", mimeType: "image/png", buffer: Buffer.alloc(11 * 1024 * 1024, 7) },
    });
    expect(big.status()).toBe(413);

    // Nothing was stored for the refused attempts, and a valid one still works afterwards.
    const marker = "SNAPSHOT-OWNER-SECRET";
    const withExif = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#36c" } })
      .jpeg()
      .withExif({ IFD0: { Copyright: marker } })
      .toBuffer();
    const ok = await submitViaApi(page, project.id, { file: { name: "s.jpg", mimeType: "image/jpeg", buffer: withExif } });
    expect(ok.status()).toBe(201);
    const { submission } = await ok.json();
    expect(submission).toMatchObject({ status: "pending", title: "API piece", project: { id: project.id } });
    expect(JSON.stringify(submission)).not.toMatch(/storage|owner|password|email/i);

    const served = await (await page.request.get(submission.imageUrl)).body();
    expect(served.includes(Buffer.from(marker))).toBe(false);
    expect((await sharp(served).metadata()).exif).toBeUndefined();
  });

  test("answers 404 for projects and submissions that are not yours, or not valid ids", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const project = await createProjectViaApi(page);

    const ctx = await guestContext(browser, ip);
    const other = await ctx.newPage();
    await signUp(other, newUser());
    expect((await submitViaApi(other, project.id)).status()).toBe(404);
    expect((await submitViaApi(page, "not-a-uuid")).status()).toBe(404);
    expect((await submitViaApi(page, "00000000-0000-4000-8000-00000000dead")).status()).toBe(404);
    expect((await page.request.get("/api/v1/me/submissions/not-a-uuid")).status()).toBe(404);
    expect((await page.request.post("/api/v1/me/submissions/not-a-uuid/withdraw")).status()).toBe(404);
    await ctx.close();
  });

  test("only a pending submission can be withdrawn", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    const project = await createProjectViaApi(page);
    const created = await submitViaApi(page, project.id);
    expect(created.status()).toBe(201);
    const { submission } = await created.json();

    for (const status of ["approved", "rejected", "withdrawn", "unpublished"] as const) {
      await setSubmissionStatus(submission.id, status);
      const res = await page.request.post(`/api/v1/me/submissions/${submission.id}/withdraw`);
      expect(res.status(), status).toBe(409);
      expect((await res.json()).error.code).toBe("invalid_transition");
    }
    await setSubmissionStatus(submission.id, "pending");
    const ok = await page.request.post(`/api/v1/me/submissions/${submission.id}/withdraw`);
    expect(ok.status()).toBe(200);
    expect((await ok.json()).submission.status).toBe("withdrawn");
  });

  test("filters and pages the author's list", async ({ page }) => {
    await signUp(page, newUser());
    const project = await createProjectViaApi(page);
    const first = (await (await submitViaApi(page, project.id, { fields: { title: "one" } })).json()).submission;
    await setSubmissionStatus(first.id, "rejected");
    await submitViaApi(page, project.id, { fields: { title: "two" } });

    const all = await (await page.request.get("/api/v1/me/submissions")).json();
    expect(all.total).toBe(2);
    expect(all.items.map((s: { title: string }) => s.title)).toEqual(["two", "one"]);
    const pending = await (await page.request.get("/api/v1/me/submissions?status=pending")).json();
    expect(pending.items.map((s: { title: string }) => s.title)).toEqual(["two"]);
    const second = await (await page.request.get("/api/v1/me/submissions?limit=1&offset=1")).json();
    expect(second.items.map((s: { title: string }) => s.title)).toEqual(["one"]);

    expect((await page.request.get("/api/v1/me/submissions?status=bogus")).status()).toBe(422);
    expect((await page.request.get("/api/v1/me/submissions?limit=0")).status()).toBe(422);
    expect((await page.request.get("/api/v1/me/submissions?offset=-1")).status()).toBe(422);
  });

  test("limits how many submissions one user can send per hour", async ({ page }) => {
    await signUp(page, newUser());
    const project = await createProjectViaApi(page, 40, 30);
    let limited = 0;
    for (let i = 0; i < 12; i++) {
      const res = await submitViaApi(page, project.id, { fields: { title: `try ${i}` } });
      // The first succeeds; the rest are refused (409 already pending) until the hourly cap, then 429.
      if (res.status() === 429) {
        limited++;
        expect(Number(res.headers()["retry-after"])).toBeGreaterThan(0);
      }
    }
    expect(limited).toBeGreaterThan(0);
  });
});

test.describe("the public gallery API", () => {
  test("lists approved work with safe fields only, and validates its query", async ({ page, request }) => {
    const u = newUser();
    await signUp(page, u);
    const tag = uniqueTag();
    const project = await createProjectViaApi(page);
    const created = await submitViaApi(page, project.id, { fields: { title: "Public piece", tags: JSON.stringify([tag]) } });
    const { submission } = await created.json();

    // Pending: invisible to the public API.
    expect((await (await request.get(`/api/v1/gallery?tag=${tag}`)).json()).items).toHaveLength(0);
    expect((await request.get(`/api/v1/gallery/${submission.id}`)).status()).toBe(404);

    await approve(submission.id);
    const list = await request.get(`/api/v1/gallery?tag=${tag}`);
    expect(list.status()).toBe(200);
    expect(list.headers()["cache-control"]).toBe("no-store");
    const body = await list.json();
    expect(body.items).toHaveLength(1);
    expect(body.nextCursor).toBeNull();
    expect(body.items[0]).toMatchObject({
      id: submission.id,
      title: "Public piece",
      tags: [tag],
      author: { displayName: u.displayName },
    });
    expect(JSON.stringify(body)).not.toMatch(/example\.test|password|storage|owner|argon2/i);

    const item = await (await request.get(`/api/v1/gallery/${submission.id}`)).json();
    expect(item.item.title).toBe("Public piece");

    // Query validation: clean 4xx errors, never a 500.
    for (const [q, status] of [
      ["limit=1000", 422],
      ["limit=abc", 422],
      ["sort=bogus", 422],
      ["author=not-a-uuid", 422],
      ["cursor=garbage", 400],
      [`cursor=${"A".repeat(600)}`, 422],
    ] as const) {
      expect((await request.get(`/api/v1/gallery?${q}`)).status(), q).toBe(status);
    }
    expect((await request.get("/api/v1/gallery/not-a-uuid")).status()).toBe(404);
  });

  test("autocompletes only tags used on approved work", async ({ page, request }) => {
    await signUp(page, newUser());
    const live = uniqueTag();
    const secret = uniqueTag();
    const p1 = await createProjectViaApi(page);
    const a = (await (await submitViaApi(page, p1.id, { fields: { tags: JSON.stringify([live]) } })).json()).submission;
    await approve(a.id);
    const p2 = await createProjectViaApi(page);
    await submitViaApi(page, p2.id, { fields: { tags: JSON.stringify([secret]) } }); // still pending

    const names = async (q: string) => (await (await request.get(`/api/v1/tags?q=${encodeURIComponent(q)}`)).json()).items.map((t: { name: string }) => t.name);
    expect(await names(live.slice(0, 7))).toContain(live);
    expect(await names(secret.slice(0, 7))).not.toContain(secret);
    expect((await request.get(`/api/v1/tags?q=${"x".repeat(61)}`)).status()).toBe(422);
    expect((await request.get("/api/v1/tags?q=%25%27%3B--")).status()).toBe(200); // hostile input is harmless
  });

  test("author profiles exist only for people with approved work", async ({ page, request }) => {
    const u = newUser();
    await signUp(page, u);
    const uid = await userId(u.email);
    expect((await request.get(`/api/v1/users/${uid}`)).status()).toBe(404); // an account is not a profile
    expect((await request.get(`/api/v1/users/${uid}/gallery`)).status()).toBe(404);

    const project = await createProjectViaApi(page);
    const { submission } = await (await submitViaApi(page, project.id)).json();
    await approve(submission.id);
    const res = await request.get(`/api/v1/users/${uid}`);
    expect(res.status()).toBe(200);
    const { profile } = await res.json();
    expect(profile).toMatchObject({ id: uid, displayName: u.displayName, approvedCount: 1 });
    expect(JSON.stringify(profile)).not.toMatch(/email|password/i);
    expect((await (await request.get(`/api/v1/users/${uid}/gallery`)).json()).items).toHaveLength(1);
    expect((await request.get("/api/v1/users/not-a-uuid")).status()).toBe(404);
  });
});

test.describe("browsing the gallery", () => {
  /** Give an author many approved submissions cheaply: they share one uploaded image. */
  async function seedPublished(page: Page, authorEmail: string, tag: string, count: number, likes: (i: number) => number = () => 0) {
    const image = await uploadViaApi(page, 60, 40);
    const authorId = await userId(authorEmail);
    const [tagRow] = await db`INSERT INTO tags (name) VALUES (${tag}) RETURNING id`;
    const base = Date.UTC(2031, 0, 1);
    const rows = Array.from({ length: count }, (_, i) => ({
      author_id: authorId,
      snapshot_image_id: image.id,
      thumbnail_image_id: image.id,
      title: `${tag}-item-${String(i).padStart(2, "0")}`,
      status: "approved",
      published_at: new Date(base + i * 60_000),
      like_count: likes(i),
    }));
    const inserted = await db`INSERT INTO submissions ${db(rows)} RETURNING id, title`;
    await db`INSERT INTO submission_tags ${db(inserted.map((r) => ({ submission_id: r.id, tag_id: tagRow!.id })))}`;
    return { authorId, titles: rows.map((r) => r.title) };
  }

  test("pages through every item exactly once, newest first", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);
    const tag = uniqueTag();
    const { titles } = await seedPublished(page, u.email, tag, 30);

    const guest = await guestContext(browser, ip);
    const gp = await guest.newPage();
    await gp.goto(`/gallery?tag=${tag}`);
    const seen: string[] = [];
    const read = async () => seen.push(...(await gp.getByTestId("gallery-card").locator("strong").allTextContents()));

    await expect(gp.getByTestId("gallery-card")).toHaveCount(24);
    await read();
    await gp.getByTestId("next-page").click();
    await expect(gp).toHaveURL(/cursor=/);
    await expect(gp.getByTestId("gallery-card")).toHaveCount(6);
    await read();
    await expect(gp.getByTestId("next-page")).toHaveCount(0); // the last page

    expect(seen).toEqual([...titles].reverse()); // newest first, no repeats, none skipped
    expect(new Set(seen).size).toBe(30);
    await guest.close();
  });

  test("sorts by likes and keeps the tag filter while paging", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);
    const tag = uniqueTag();
    const { titles } = await seedPublished(page, u.email, tag, 30, (i) => (i === 7 ? 99 : i === 3 ? 50 : 0));

    const guest = await guestContext(browser, ip);
    const gp = await guest.newPage();
    await gp.goto(`/gallery?tag=${tag}&sort=likes`);
    const first = await gp.getByTestId("gallery-card").locator("strong").allTextContents();
    expect(first.slice(0, 2)).toEqual([titles[7], titles[3]]); // most liked first
    await gp.getByTestId("next-page").click();
    await expect(gp).toHaveURL(/cursor=/); // the first page's URL already had sort and tag
    await expect(gp).toHaveURL(/sort=likes/);
    await expect(gp).toHaveURL(new RegExp(`tag=${tag}`));
    await expect(gp.getByTestId("gallery-card")).toHaveCount(6);
    const rest = await gp.getByTestId("gallery-card").locator("strong").allTextContents();
    expect(new Set([...first, ...rest]).size).toBe(30);

    await gp.getByRole("link", { name: "Newest" }).click();
    await expect(gp).not.toHaveURL(/cursor=|sort=likes/); // back to the first page, newest first
    await expect(gp.getByTestId("gallery-card").first().locator("strong")).toHaveText(titles[29]!);
    await guest.close();
  });

  test("a stale or tampered page link starts over instead of showing an error", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);
    const tag = uniqueTag();
    await seedPublished(page, u.email, tag, 3);

    const guest = await guestContext(browser, ip);
    const gp = await guest.newPage();
    const res = await gp.goto(`/gallery?tag=${tag}&cursor=tampered-value`);
    expect(res?.status()).toBe(200);
    await expect(gp).not.toHaveURL(/cursor=/);
    await expect(gp.getByTestId("gallery-card")).toHaveCount(3);
    await guest.close();
  });

  test("author pages list and page that author's work", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);
    const { authorId } = await seedPublished(page, u.email, uniqueTag(), 26);
    const guest = await guestContext(browser, ip);
    const gp = await guest.newPage();
    await gp.goto(`/users/${authorId}`);
    await expect(gp.getByRole("heading", { name: u.displayName })).toBeVisible();
    await expect(gp.getByText("26 pieces in the gallery")).toBeVisible();
    await expect(gp.getByTestId("gallery-card")).toHaveCount(24);
    await gp.getByTestId("next-page").click();
    await expect(gp.getByTestId("gallery-card")).toHaveCount(2);
    await guest.close();
  });

  test("the home page shows the latest approved work", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);
    const project = await createProjectViaApi(page);
    const title = `home-${randomBytes(4).toString("hex")}`;
    const { submission } = await (await submitViaApi(page, project.id, { fields: { title } })).json();
    await approve(submission.id, { at: new Date(Date.UTC(2099, 0, 1)) }); // newer than anything else

    const guest = await guestContext(browser, ip);
    const gp = await guest.newPage();
    await gp.goto("/");
    await expect(gp.getByRole("heading", { name: "Latest from the gallery" })).toBeVisible();
    await expect(gp.getByTestId("gallery-card").first().locator("strong")).toHaveText(title);
    await guest.close();
  });
});

test.describe("other pages", () => {
  test("the guidelines are public", async ({ page }) => {
    const res = await page.goto("/guidelines");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Content guidelines" })).toBeVisible();
    await expect(page).toHaveTitle(titleFor("Content guidelines")); // the layout template adds the site name
    await expect(page.getByText(SITE_NAME).first()).toBeVisible(); // and the policy text uses it too
  });

  test("the home page and the browser tab carry the site name", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(SITE_NAME);
    await expect(page.getByRole("heading", { level: 1, name: SITE_NAME })).toBeVisible();
  });

  test("the privacy policy is public, linked from every page's footer, and honest about OpenAI and deletion", async ({ page }) => {
    const res = await page.goto("/privacy");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Privacy policy" })).toBeVisible();
    await expect(page.getByText("OpenAI", { exact: false }).first()).toBeVisible();
    await expect(page.getByText("permanently deletes your projects")).toBeVisible();
    await expect(page.getByText(`within ${BACKUP_RETENTION_TEXT}`)).toBeVisible(); // the backup retention is stated

    await page.goto("/gallery");
    await page.getByRole("contentinfo").getByRole("link", { name: "Privacy" }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await page.getByRole("contentinfo").getByRole("link", { name: "Guidelines" }).click();
    await expect(page).toHaveURL(/\/guidelines$/);
  });

  test("missing and malformed addresses are a friendly 404, never an error", async ({ page }) => {
    for (const url of [
      "/gallery/00000000-0000-4000-8000-00000000dead",
      "/gallery/not-a-uuid",
      "/users/00000000-0000-4000-8000-00000000dead",
      "/users/not-a-uuid",
      "/no/such/page",
    ]) {
      const res = await page.goto(url);
      expect(res?.status(), url).toBe(404);
      await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    }
  });

  test("an existing account with no approved work has no profile page", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);
    const guest = await guestContext(browser, ip);
    const gp = await guest.newPage();
    expect((await gp.goto(`/users/${await userId(u.email)}`))?.status()).toBe(404);
    await guest.close();
  });
});
