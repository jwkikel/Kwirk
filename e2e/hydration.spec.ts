import { expect, test } from "./helpers";

// When a page's scripts don't run, buttons stay disabled. Nothing running can explain that, so the
// explanation is in the server-rendered HTML and revealed by CSS.

test.describe("when the page's scripts don't run", () => {
  test("the sign-in button is disabled and the page explains why (after a few seconds)", async ({ page }) => {
    await page.route("**/_next/static/**/*.js", (route) => route.abort());
    await page.goto("/sign-in");

    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeDisabled();
    const hint = page.getByTestId("hydration-hint");
    await expect(hint).toBeHidden(); // not at first: scripts are normally just a moment away
    await expect(hint).toBeVisible({ timeout: 8000 });
    await expect(hint).toContainText("still loading its scripts");
    await expect(hint).toContainText("http://localhost:3000");
  });

  test("when scripts run, the notice never shows and the button works", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
    await expect(page.getByTestId("hydration-hint")).toHaveCount(0); // removed once the page is live
    await page.waitForTimeout(4500); // longer than the reveal delay
    await expect(page.getByTestId("hydration-hint")).toHaveCount(0);
  });

  test("a failed login shows its error rather than doing nothing", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("nobody@example.test");
    await page.getByLabel("Password").fill("wrong-password-123");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByTestId("form-error")).toHaveText("Incorrect email or password.");
  });
});
