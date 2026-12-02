import { type Page, expect, test } from "@playwright/test";
import sharp from "sharp";
import { SITE_SLUG } from "../src/lib/brand";

const W = 1200;
const H = 800;

/** A solid pure-red PNG, so effects are easy to detect in the exported pixels. */
const redPng = () =>
  sharp({ create: { width: W, height: H, channels: 3, background: { r: 255, g: 0, b: 0 } } })
    .png()
    .toBuffer();

async function openEditor(page: Page) {
  await page.goto("/editor");
  await page.getByTestId("file-input").setInputFiles({
    name: "red.png",
    mimeType: "image/png",
    buffer: await redPng(),
  });
  await expect(page.locator("[data-testid=canvas-area] canvas").first()).toBeVisible();
}

const layers = (page: Page) => page.getByRole("button", { name: "Delete layer" });

test("upload, decorate, undo, and download at full resolution", async ({ page }) => {
  await openEditor(page);

  await page.getByRole("button", { name: "Add Star stamp" }).click();
  await expect(layers(page)).toHaveCount(1);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(layers(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Redo" }).click();
  await expect(layers(page)).toHaveCount(1);

  await page.getByLabel("Grayscale").check();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download PNG" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${SITE_SLUG}.png`);
  const path = await download.path();

  // Full resolution, regardless of the on-screen scale.
  const meta = await sharp(path).metadata();
  expect([meta.width, meta.height]).toEqual([W, H]);

  // Grayscale was applied: a corner pixel (away from the centered stamp) is no longer red.
  const { data } = await sharp(path).extract({ left: 5, top: 5, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
  const [r, g, b] = [data[0]!, data[1]!, data[2]!];
  expect(Math.abs(r - g)).toBeLessThan(4);
  expect(Math.abs(g - b)).toBeLessThan(4);
});

test("export does not include selection handles", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Add Star stamp" }).click(); // leaves the stamp selected
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download PNG" }).click(),
  ]);
  // The stamp is centered. Transformer anchors sit at its corners; sample where one would be:
  // the stamp box is ~96px, centered, so its top-left corner is near (552, 352).
  const { data } = await sharp(await download.path()).extract({ left: 546, top: 346, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
  expect([data[0], data[1], data[2]]).toEqual([255, 0, 0]);
});

test("text layers can be added and edited", async ({ page }) => {
  await openEditor(page);
  await page.getByLabel("New text").fill("Hi there");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByLabel("Selected text")).toHaveValue("Hi there");
  await page.getByLabel("Selected text").fill("Changed");
  await expect(page.getByRole("button", { name: /“Changed”/ })).toBeVisible();
});

test("work survives a reload (guest autosave)", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Add Crown stamp" }).click();
  await page.getByLabel("Sepia").check();
  await expect(layers(page)).toHaveCount(1);
  await page.waitForTimeout(1200); // autosave is debounced

  await page.reload();
  await expect(page.locator("[data-testid=canvas-area] canvas").first()).toBeVisible();
  await expect(layers(page)).toHaveCount(1);
  await expect(page.getByLabel("Sepia")).toBeChecked();

  await page.getByRole("button", { name: "Start over" }).click();
  await page.reload();
  await expect(page.getByTestId("file-input")).toBeVisible(); // draft was cleared
});

test("editing produces no console errors or React warnings", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));

  await openEditor(page);
  await page.getByRole("button", { name: "Add Star stamp" }).click();
  await page.getByRole("button", { name: "Add Crown stamp" }).click();
  await page.getByLabel("New text").fill("x");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByLabel("Blur").check();
  await page.getByLabel("Blur Radius").fill("20");
  await page.getByRole("button", { name: "Bring forward" }).first().click();
  await page.getByRole("button", { name: "Undo" }).click();

  expect(problems).toEqual([]);
});

test("rejects files that are not supported images", async ({ page }) => {
  await page.goto("/editor");
  await page.getByTestId("file-input").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not an image"),
  });
  await expect(page.getByTestId("error-banner")).toContainText("PNG, JPEG, or WebP");
  await expect(page.getByTestId("file-input")).toBeVisible();
});

test("rejects a file that claims to be an image but is not", async ({ page }) => {
  await page.goto("/editor");
  await page.getByTestId("file-input").setInputFiles({
    name: "fake.png",
    mimeType: "image/png",
    buffer: Buffer.from("definitely not a png"),
  });
  await expect(page.getByTestId("error-banner")).toContainText("couldn't be read");
});
