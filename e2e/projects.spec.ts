import { access } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
  IMG_H,
  IMG_W,
  cleanup,
  db,
  expect,
  layerButtons,
  newUser,
  projectIdOf,
  redPng,
  saveButton,
  saveNewProject,
  saveStatus,
  signIn,
  signUp,
  startEditing,
  test,
  track,
  userId,
} from "./helpers";
import type { Page } from "@playwright/test";

test.afterEach(async () => {
  await cleanup();
});

const fileExists = (p: string) => access(p).then(() => true, () => false);

test.describe("saving and reopening", () => {
  test("a saved project appears in My Projects with a preview and reopens exactly as left", async ({ page }) => {
    await signUp(page, newUser());
    await saveNewProject(page, "Holiday");

    await page.goto("/me/projects");
    const card = page.getByTestId("project-card");
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("heading", { name: "Holiday" })).toBeVisible();
    await expect(card).toContainText(`${IMG_W}×${IMG_H}`);

    // The preview image really loads (it is served through the access-checked endpoint).
    const img = card.getByRole("img", { name: "Preview of Holiday" });
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);

    await card.getByRole("link", { name: "Open", exact: true }).click();
    await expect(page).toHaveURL(/\/editor\?project=/);
    await expect(page.locator("[data-testid=canvas-area] canvas").first()).toBeVisible();
    await expect(layerButtons(page)).toHaveCount(1);
    await expect(page.getByLabel("Sepia")).toBeChecked();
    await expect(page.getByLabel("Project name")).toHaveValue("Holiday");
    await expect(saveStatus(page)).toHaveText("All changes saved");
  });

  test("edits are flagged as unsaved, saved, and survive a reload", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    const id = await saveNewProject(page);

    await page.getByRole("button", { name: "Add Crown stamp" }).click();
    await expect(saveStatus(page)).toHaveText("Unsaved changes");
    await saveButton(page).click();
    await expect(saveStatus(page)).toHaveText("All changes saved");

    await page.reload();
    await expect(layerButtons(page)).toHaveCount(2);
    await expect(saveStatus(page)).toHaveText("All changes saved");

    const [row] = await db`SELECT version FROM projects WHERE id = ${id}`;
    expect(row?.version).toBe(2);
  });

  test("undoing back to the saved state clears the unsaved flag", async ({ page }) => {
    await signUp(page, newUser());
    await saveNewProject(page);
    await page.getByRole("button", { name: "Add Crown stamp" }).click();
    await expect(saveStatus(page)).toHaveText("Unsaved changes");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(saveStatus(page)).toHaveText("All changes saved");
  });

  test("renaming in the editor is saved with the project", async ({ page }) => {
    await signUp(page, newUser());
    await saveNewProject(page, "Before");
    await page.getByLabel("Project name").fill("After");
    await expect(saveStatus(page)).toHaveText("Unsaved changes");
    await saveButton(page).click();
    await expect(saveStatus(page)).toHaveText("All changes saved");
    await page.goto("/me/projects");
    await expect(page.getByRole("heading", { name: "After" })).toBeVisible();
  });

  test("two tabs cannot silently overwrite each other", async ({ page, context }) => {
    await signUp(page, newUser());
    const id = await saveNewProject(page);

    const other = await context.newPage();
    await other.goto(`/editor?project=${id}`);
    await expect(layerButtons(other)).toHaveCount(1);

    // Tab 1 saves a change first.
    await page.getByRole("button", { name: "Add Crown stamp" }).click();
    await saveButton(page).click();
    await expect(saveStatus(page)).toHaveText("All changes saved");

    // Tab 2, now stale, tries to save a different change.
    await other.getByLabel("New text").fill("stale edit");
    await other.getByRole("button", { name: "Add", exact: true }).click();
    await saveButton(other).click();
    await expect(other.getByTestId("save-error")).toContainText("changed somewhere else");
    await expect(other.getByRole("button", { name: "Reload latest" })).toBeVisible();

    // Nothing was overwritten: the server still has tab 1's version (2 layers: star + crown).
    const [row] = await db`SELECT version, jsonb_array_length(document->'layers') AS layers FROM projects WHERE id = ${id}`;
    expect(row).toMatchObject({ version: 2, layers: 2 });

    await other.getByRole("button", { name: "Reload latest" }).click();
    await expect(layerButtons(other)).toHaveCount(2);
    await expect(saveStatus(other)).toHaveText("All changes saved");
  });

  test("warns before leaving with unsaved changes", async ({ page }) => {
    await signUp(page, newUser());
    await startEditing(page);
    await page.getByRole("button", { name: "Add Star stamp" }).click();
    await expect(saveStatus(page)).toHaveText("Not saved yet");

    const dialog = page.waitForEvent("dialog");
    await page.close({ runBeforeUnload: true });
    expect((await dialog).type()).toBe("beforeunload");
    await (await dialog).dismiss();
  });
});

test.describe("guest to account handoff", () => {
  test("a guest's draft is saved to their new account after signing up", async ({ page }) => {
    const u = newUser();
    await startEditing(page); // as a guest
    await page.getByRole("button", { name: "Add Star stamp" }).click();
    await page.getByLabel("Blur").check();
    await expect(layerButtons(page)).toHaveCount(1);

    await page.getByRole("button", { name: "Save to account" }).click();
    await expect(page).toHaveURL(/\/sign-in\?next=%2Feditor%3Fsave%3D1/);

    await page.getByRole("button", { name: "Create an account" }).click();
    await page.getByLabel("Email").fill(u.email);
    await page.getByLabel("Display name").fill(u.displayName);
    await page.getByLabel("Password").fill(u.password);
    await page.getByRole("button", { name: "Create account" }).click();

    // Back in the editor, the draft is restored and saved without any further clicks.
    await expect(page).toHaveURL(/\/editor\?project=/, { timeout: 15_000 });
    await expect(saveStatus(page)).toHaveText("All changes saved");
    await expect(layerButtons(page)).toHaveCount(1);
    await expect(page.getByRole("checkbox", { name: "Blur" })).toBeChecked();
    await track(u.email);

    const [row] = await db`
      SELECT p.name, jsonb_array_length(p.document->'layers') AS layers, p.version
      FROM projects p WHERE p.owner_id = ${await userId(u.email)}`;
    expect(row).toMatchObject({ name: "Untitled", layers: 1, version: 1 });

    // The local draft was consumed, so a signed-in visitor does not see a stale copy later.
    const drafts = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const open = indexedDB.open("megaflair-guest");
          open.onsuccess = () => {
            const tx = open.result.transaction("drafts", "readonly").objectStore("drafts").count();
            tx.onsuccess = () => resolve(tx.result);
          };
        }),
    );
    expect(drafts).toBe(0);
  });

  test("an existing user can sign in from the Save prompt and keep their draft", async ({ page, context }) => {
    const u = newUser();
    await signUp(page, u);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    await context.clearCookies();

    await startEditing(page);
    await page.getByRole("button", { name: "Add Crown stamp" }).click();
    await page.getByRole("button", { name: "Save to account" }).click();
    await page.getByLabel("Email").fill(u.email);
    await page.getByLabel("Password").fill(u.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    await expect(page).toHaveURL(/\/editor\?project=/, { timeout: 15_000 });
    await expect(saveStatus(page)).toHaveText("All changes saved");
    await expect(layerButtons(page)).toHaveCount(1);
  });

  test("opening a saved project while signed out goes through sign-in and back", async ({ page, context }) => {
    const u = newUser();
    await signUp(page, u);
    const id = await saveNewProject(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible(); // sign-out reloads the page
    await context.clearCookies();

    await page.goto(`/editor?project=${id}`);
    await expect(page).toHaveURL(/\/sign-in\?next=%2Feditor%3Fproject%3D/);
    await signIn(page, u, `/editor?project=${id}`);
    await expect(page).toHaveURL(new RegExp(`/editor\\?project=${id}`));
    await expect(layerButtons(page)).toHaveCount(1);
  });
});

test.describe("shared computers", () => {
  // Navigation below uses link clicks, not page.goto: a click is a client-side navigation that
  // keeps the editor's in-memory state alive, which is exactly how a leak between users happens.
  const openEditorByLink = async (page: Page) => {
    await page.getByRole("link", { name: "Editor", exact: true }).click();
    await expect(page).toHaveURL(/\/editor$/);
  };

  test("a saved project open in memory is not visible to the next user after sign-out", async ({ page }) => {
    await signUp(page, newUser());
    await saveNewProject(page, "Alice private project");
    await expect(layerButtons(page)).toHaveCount(1);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();

    await openEditorByLink(page);
    await expect(page.getByTestId("file-input")).toBeVisible(); // empty, not Alice's canvas
    await expect(layerButtons(page)).toHaveCount(0);

    // Bob signs up in the same tab and sees nothing of Alice's.
    await signUp(page, newUser());
    await openEditorByLink(page);
    await expect(page.getByTestId("file-input")).toBeVisible();
    await expect(page.getByLabel("Project name")).toHaveCount(0);
    await page.getByRole("banner").getByRole("link", { name: "Projects" }).click();
    await expect(page.getByTestId("no-projects")).toBeVisible();
  });

  test("unsaved work autosaved on the device is not restored for the next user after sign-out", async ({ page }) => {
    // Alice is signed in with brand-new work that has never been saved, so it is autosaved
    // locally in IndexedDB.
    await signUp(page, newUser());
    await startEditing(page);
    await page.getByRole("button", { name: "Add Star stamp" }).click();
    await expect(saveStatus(page)).toHaveText("Not saved yet");
    await page.waitForTimeout(900); // autosave is debounced

    page.on("dialog", (d) => void d.accept()); // the "unsaved changes" prompt a real user would see
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();

    await openEditorByLink(page);
    await expect(page.getByTestId("file-input")).toBeVisible(); // Alice's draft was deleted
    await expect(layerButtons(page)).toHaveCount(0);

    await page.goto("/editor"); // and a full reload does not bring it back either
    await expect(page.getByTestId("file-input")).toBeVisible();
  });

  test("a guest's draft is still there after a reload (sign-out clearing must not affect guests)", async ({ page }) => {
    await startEditing(page);
    await page.getByRole("button", { name: "Add Star stamp" }).click();
    await page.waitForTimeout(800);
    await page.reload();
    await expect(layerButtons(page)).toHaveCount(1);
  });
});

test.describe("My Projects", () => {
  test("starts empty, then renames and deletes projects", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    await page.goto("/me/projects");
    await expect(page.getByTestId("no-projects")).toBeVisible();

    const id = await saveNewProject(page, "Original");
    const uid = await userId(u.email);
    const [before] = await db`SELECT storage_key FROM stored_images WHERE owner_id = ${uid}`;
    expect(before).toBeDefined();

    await page.goto("/me/projects");
    const card = page.getByTestId("project-card");
    await card.getByRole("button", { name: "Rename" }).click();
    await card.getByLabel("New name").fill("Renamed project");
    await card.getByRole("button", { name: "Save", exact: true }).click();
    await expect(card.getByRole("heading", { name: "Renamed project" })).toBeVisible();

    await card.getByRole("button", { name: "Delete" }).click();
    await expect(card).toContainText("This can't be undone");
    await card.getByRole("button", { name: "Keep" }).click();
    await expect(card).toHaveCount(1); // cancelled

    await card.getByRole("button", { name: "Delete" }).click();
    await card.getByRole("button", { name: "Yes, delete" }).click();
    await expect(page.getByTestId("no-projects")).toBeVisible();

    // Everything it used is really gone: rows, and the files on disk.
    expect(await db`SELECT 1 FROM projects WHERE id = ${id}`).toHaveLength(0);
    expect(await db`SELECT 1 FROM stored_images WHERE owner_id = ${uid}`).toHaveLength(0);
    const dir = process.env.IMAGE_STORAGE_DIR ?? ".data/images";
    expect(await fileExists(path.join(dir, before!.storage_key as string))).toBe(false);
  });

  test("guests are sent to sign in", async ({ page }) => {
    await page.goto("/me/projects");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fme%2Fprojects/);
  });
});

test.describe("privacy between users", () => {
  test("images are served only to people allowed to see them", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const id = await saveNewProject(page);

    const api = await page.request.get(`/api/v1/me/projects/${id}`);
    const { project } = await api.json();
    expect(api.headers()["etag"]).toBe(`"${project.version}"`);
    expect(JSON.stringify(project)).not.toMatch(/storage|owner_id|ownerId/);

    // The owner gets the bytes, with hardening headers.
    const mine = await page.request.get(project.sourceImageUrl);
    expect(mine.status()).toBe(200);
    expect(mine.headers()["content-type"]).toBe("image/png");
    expect(mine.headers()["x-content-type-options"]).toBe("nosniff");
    expect(mine.headers()["content-security-policy"]).toContain("sandbox");
    expect(mine.headers()["cache-control"]).toContain("private");
    expect((await sharp(await mine.body()).metadata()).width).toBe(IMG_W);

    // A guest and another signed-in user both get a plain 404.
    const guestCtx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    expect((await guestCtx.request.get(project.sourceImageUrl)).status()).toBe(404);
    const thumb = project.thumbnailUrl ?? (await (await page.request.get(`/api/v1/me/projects/${id}`)).json()).project.thumbnailUrl;
    if (thumb) expect((await guestCtx.request.get(thumb)).status()).toBe(404);
    await guestCtx.close();

    const strangerCtx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    const stranger = await strangerCtx.newPage();
    await signUp(stranger, newUser());
    expect((await stranger.request.get(project.sourceImageUrl)).status()).toBe(404);

    // Malformed ids are "not found" too, never a server error.
    expect((await page.request.get("/api/v1/images/not-a-uuid")).status()).toBe(404);
    expect((await page.request.get("/api/v1/images/00000000-0000-4000-8000-00000000dead")).status()).toBe(404);
    await strangerCtx.close();
  });

  test("another user's project cannot be read, changed, or deleted", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const id = await saveNewProject(page);

    const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    const intruder = await ctx.newPage();
    await signUp(intruder, newUser());

    expect((await intruder.request.get(`/api/v1/me/projects/${id}`)).status()).toBe(404);
    const doc = { schemaVersion: 1, canvas: { width: IMG_W, height: IMG_H }, layers: [], effects: [] };
    expect((await intruder.request.put(`/api/v1/me/projects/${id}`, { headers: { "if-match": '"1"' }, data: { document: doc } })).status()).toBe(404);
    expect((await intruder.request.patch(`/api/v1/me/projects/${id}`, { data: { name: "hijacked" } })).status()).toBe(404);
    expect((await intruder.request.delete(`/api/v1/me/projects/${id}`)).status()).toBe(404);

    // Through the UI the intruder sees a clear message, not the project.
    await intruder.goto(`/editor?project=${id}`);
    await expect(intruder.getByTestId("error-banner")).toContainText("doesn't exist, or it isn't yours");
    expect((await (await intruder.request.get("/api/v1/me/projects")).json()).items).toHaveLength(0);

    // The owner's project is untouched.
    const [row] = await db`SELECT name, version FROM projects WHERE id = ${id}`;
    expect(row).toMatchObject({ name: "Holiday", version: 1 });
    await ctx.close();
  });
});

test.describe("project API contract", () => {
  async function createViaApi(page: Page) {
    const upload = await page.request.post("/api/v1/me/images", {
      multipart: { file: { name: "a.png", mimeType: "image/png", buffer: await redPng(300, 200) } },
    });
    expect(upload.status()).toBe(201);
    const { image } = await upload.json();
    const doc = { schemaVersion: 1, canvas: { width: 300, height: 200 }, layers: [], effects: [] };
    const created = await page.request.post("/api/v1/me/projects", { data: { name: "api", sourceImageId: image.id, document: doc } });
    expect(created.status()).toBe(201);
    return { project: (await created.json()).project, doc };
  }

  test("saving needs If-Match, and rejects malformed, stale, and invalid requests", async ({ page }) => {
    await signUp(page, newUser());
    const { project, doc } = await createViaApi(page);
    const url = `/api/v1/me/projects/${project.id}`;

    const missing = await page.request.put(url, { data: { document: doc } });
    expect(missing.status()).toBe(428);
    expect((await missing.json()).error.code).toBe("precondition_required");

    expect((await page.request.put(url, { headers: { "if-match": "abc" }, data: { document: doc } })).status()).toBe(400);
    expect((await page.request.put(url, { headers: { "if-match": '"99"' }, data: { document: doc } })).status()).toBe(412);

    const ok = await page.request.put(url, { headers: { "if-match": '"1"' }, data: { document: doc, name: "v2" } });
    expect(ok.status()).toBe(200);
    expect(ok.headers()["etag"]).toBe('"2"');

    const badDoc = await page.request.put(url, { headers: { "if-match": '"2"' }, data: { document: { ...doc, layers: [{ type: "script" }] } } });
    expect(badDoc.status()).toBe(422);
    expect((await badDoc.json()).error.fields).toBeDefined();

    const wrongSize = await page.request.put(url, {
      headers: { "if-match": '"2"' },
      data: { document: { ...doc, canvas: { width: 10, height: 10 } } },
    });
    expect(wrongSize.status()).toBe(422);
    expect((await wrongSize.json()).error.code).toBe("canvas_mismatch");
  });

  test("a project cannot be built on someone else's image or an unknown one", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const upload = await page.request.post("/api/v1/me/images", {
      multipart: { file: { name: "a.png", mimeType: "image/png", buffer: await redPng(300, 200) } },
    });
    const { image } = await upload.json();

    const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    const thief = await ctx.newPage();
    await signUp(thief, newUser());
    const doc = { schemaVersion: 1, canvas: { width: 300, height: 200 }, layers: [], effects: [] };

    const stolen = await thief.request.post("/api/v1/me/projects", { data: { sourceImageId: image.id, document: doc } });
    expect(stolen.status()).toBe(422);
    expect((await stolen.json()).error.fields.sourceImageId).toBeDefined();
    const unknown = await thief.request.post("/api/v1/me/projects", {
      data: { sourceImageId: "00000000-0000-4000-8000-00000000dead", document: doc },
    });
    expect(unknown.status()).toBe(422);
    await ctx.close();
  });

  test("project writes from another site are refused", async ({ page }) => {
    await signUp(page, newUser());
    const { project, doc } = await createViaApi(page);
    const res = await page.request.put(`/api/v1/me/projects/${project.id}`, {
      headers: { "if-match": '"1"', "sec-fetch-site": "cross-site" },
      data: { document: doc },
    });
    expect(res.status()).toBe(403);
    expect((await page.request.delete(`/api/v1/me/projects/${project.id}`, { headers: { origin: "https://evil.example" } })).status()).toBe(403);
    expect((await page.request.get(`/api/v1/me/projects/${project.id}`)).status()).toBe(200);
  });
});

test.describe("upload hardening", () => {
  const upload = (page: Page, file: { name: string; mimeType: string; buffer: Buffer }) =>
    page.request.post("/api/v1/me/images", { multipart: { file } });

  test("guests cannot upload", async ({ page }) => {
    const res = await upload(page, { name: "a.png", mimeType: "image/png", buffer: await redPng(10, 10) });
    expect(res.status()).toBe(401);
  });

  test("files are judged by their bytes, not their name or declared type", async ({ page }) => {
    await signUp(page, newUser());

    const notAnImage = await upload(page, { name: "cat.png", mimeType: "image/png", buffer: Buffer.from("MZ this is really an exe") });
    expect(notAnImage.status()).toBe(422);
    expect((await notAnImage.json()).error.code).toBe("invalid_image");

    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"><script>alert(1)</script></svg>');
    expect((await upload(page, { name: "x.png", mimeType: "image/png", buffer: svg })).status()).toBe(422);

    const gif = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).gif().toBuffer();
    expect((await upload(page, { name: "x.png", mimeType: "image/png", buffer: gif })).status()).toBe(422);

    const truncated = (await redPng(400, 400)).subarray(0, 80);
    expect((await upload(page, { name: "x.png", mimeType: "image/png", buffer: truncated })).status()).toBe(422);

    // A real PNG is accepted even if mislabelled.
    expect((await upload(page, { name: "weird.txt", mimeType: "text/plain", buffer: await redPng(20, 20) })).status()).toBe(201);
  });

  test("oversized uploads are refused", async ({ page }) => {
    await signUp(page, newUser());
    const big = Buffer.alloc(11 * 1024 * 1024, 1);
    const res = await upload(page, { name: "big.png", mimeType: "image/png", buffer: big });
    expect(res.status()).toBe(413);
  });

  test("malformed upload requests get clean errors", async ({ page }) => {
    await signUp(page, newUser());
    const json = await page.request.post("/api/v1/me/images", { data: { not: "multipart" } });
    expect(json.status()).toBe(400);
    expect((await json.json()).error.code).toBe("expected_multipart");

    const noFile = await page.request.post("/api/v1/me/images", { multipart: { other: "value" } });
    expect(noFile.status()).toBe(422);
    expect((await noFile.json()).error.fields.file).toBeDefined();
  });

  test("stored images are re-encoded: EXIF data and hidden payloads do not survive", async ({ page }) => {
    await signUp(page, newUser());
    const marker = "PRIVATE-GPS-AND-OWNER-DETAILS";
    const withExif = await sharp({ create: { width: 200, height: 100, channels: 3, background: "#369" } })
      .jpeg()
      .withExif({ IFD0: { Copyright: marker } })
      .toBuffer();
    const polyglot = Buffer.concat([withExif, Buffer.from("TRAILING-HIDDEN-PAYLOAD")]);
    expect(polyglot.includes(Buffer.from(marker))).toBe(true);

    const res = await upload(page, { name: "photo.jpg", mimeType: "image/jpeg", buffer: polyglot });
    expect(res.status()).toBe(201);
    const { image } = await res.json();
    expect(image).toMatchObject({ width: 200, height: 100 });

    const served = await (await page.request.get(image.url)).body();
    expect(served.includes(Buffer.from(marker))).toBe(false);
    expect(served.includes(Buffer.from("TRAILING-HIDDEN-PAYLOAD"))).toBe(false);
    expect((await sharp(served).metadata()).exif).toBeUndefined();
  });
});
