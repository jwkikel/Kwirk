import { cleanup, expect, isVerified, newUser, redPng, saveNewProject, signUp, submissionIdFor, test } from "./helpers";

// Runs against `next dev` (see playwright.config.ts). In development React runs every effect twice,
// which once made the Submit dialog open and immediately close again, so "Submit to gallery"
// appeared to do nothing. Development also has no mail server: confirmation links are shown in the
// page instead.

test.afterEach(async () => {
  await cleanup();
});

const dialog = (page: import("@playwright/test").Page) => page.getByRole("dialog", { name: "Submit to the gallery" });

async function fillAndSubmit(page: import("@playwright/test").Page, title: string) {
  const d = dialog(page);
  await d.getByLabel("Title").fill(title);
  await d.getByRole("checkbox", { name: /content guidelines/ }).check();
  await d.getByRole("button", { name: "Submit", exact: true }).click();
}

test.describe("in development mode", () => {
  test("the Submit dialog opens and stays open", async ({ page }) => {
    await signUp(page, newUser());
    await saveNewProject(page, "Dev dialog");
    await page.getByRole("button", { name: "Submit to gallery" }).click();
    await expect(dialog(page)).toBeVisible();
    await page.waitForTimeout(1500); // the bug closed it within a moment
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toBeHidden();
  });

  test("one click on Submit saves an unsaved project first, then opens the dialog", async ({ page }) => {
    await signUp(page, newUser());
    await page.goto("/editor");
    await page.getByTestId("file-input").setInputFiles({
      name: "a.png",
      mimeType: "image/png",
      buffer: await redPng(300, 200),
    });
    await expect(page.locator("[data-testid=canvas-area] canvas").first()).toBeVisible();
    await page.getByRole("button", { name: "Submit to gallery" }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(page).toHaveURL(/\/editor\?project=/);
    await page.waitForTimeout(1500);
    await expect(dialog(page)).toBeVisible();
  });

  test("an unconfirmed email is explained in the dialog; the banner supplies the link; then submitting works", async ({ page }) => {
    const u = newUser();
    await signUp(page, u, "/", { verify: false });
    const projectId = await saveNewProject(page, "Needs confirming");

    // Refused with a reason, shown in the dialog (previously the dialog vanished, so nothing showed).
    await page.getByRole("button", { name: "Submit to gallery" }).click();
    await fillAndSubmit(page, "Needs confirming");
    await expect(dialog(page).getByTestId("form-error")).toContainText("Verify your email address first");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();

    // No email exists in development, so the banner says so and gives the link.
    const banner = page.getByTestId("verify-banner");
    await expect(banner).toContainText("Development mode: no email is sent");
    await banner.getByRole("button", { name: "Show the confirmation link" }).click();
    const link = banner.getByTestId("dev-verify-link");
    await expect(link).toBeVisible();
    expect(await link.getAttribute("href")).toMatch(/\/verify-email\?token=[A-Za-z0-9_-]{43}$/);

    await link.click();
    await page.getByRole("button", { name: "Confirm my email" }).click();
    await expect(page.getByTestId("form-notice")).toContainText("confirmed");
    await expect(page.getByTestId("verify-banner")).toHaveCount(0); // gone at once, no reload needed
    expect(await isVerified(u.email)).toBe(true);

    // Back in the editor the same flow now goes through.
    await page.goto(`/editor?project=${projectId}`);
    await page.getByRole("button", { name: "Submit to gallery" }).click();
    await fillAndSubmit(page, "Needs confirming");
    await expect(page).toHaveURL(/\/me\/submissions$/, { timeout: 30_000 });
    expect(await submissionIdFor(u.email)).toBeTruthy();
    await expect(page.getByTestId("status-badge")).toHaveAttribute("data-status", "pending");
  });

  test("the sign-in page comes alive at 127.0.0.1 as well as localhost", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: "http://127.0.0.1:3100" });
    const page = await ctx.newPage();
    await page.goto("/sign-in");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
    await page.getByLabel("Email").fill("nobody@example.test");
    await page.getByLabel("Password").fill("wrong-password-123");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByTestId("form-error")).toHaveText("Incorrect email or password.");
    await ctx.close();
  });
});
