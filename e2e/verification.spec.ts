import { cleanup, db, expect, insertVerificationToken, isVerified, newUser, signUp, submitViaApi, test, userId } from "./helpers";

test.afterEach(async () => {
  await cleanup();
});

test.describe("email verification", () => {
  test("a new account is unverified: it sees a banner and can't use public features", async ({ page }) => {
    const u = newUser();
    await signUp(page, u, "/", { verify: false });
    await expect(page.getByTestId("verify-banner")).toContainText(u.email);
    // A production build never offers the development shortcut, in the page or the API.
    await expect(page.getByTestId("verify-banner")).not.toContainText("Development mode");
    expect(await isVerified(u.email)).toBe(false);

    // Private features still work…
    const up = await page.request.get("/api/v1/me/projects");
    expect(up.status()).toBe(200);

    // …public ones say why they're refused.
    const res = await page.request.post("/api/v1/gallery/00000000-0000-4000-8000-000000000000/comments", { data: { body: "hello" } });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe("email_unverified");
    expect((await page.request.put("/api/v1/gallery/00000000-0000-4000-8000-000000000000/like")).status()).toBe(403);
    expect((await page.request.post("/api/v1/gallery/00000000-0000-4000-8000-000000000000/reports", { data: { category: "spam" } })).status()).toBe(403);
  });

  test("submitting to the gallery needs a verified address, and works right after verification", async ({ page }) => {
    const u = newUser();
    await signUp(page, u, "/", { verify: false });

    // The submit itself is refused, with a clear reason, before anything is processed.
    const early = await page.request.post("/api/v1/me/projects/00000000-0000-4000-8000-000000000000/submissions", {
      multipart: { file: { name: "a.png", mimeType: "image/png", buffer: Buffer.from("x") }, title: "Too early", guidelinesAccepted: "true" },
    });
    expect(early.status()).toBe(403);
    expect((await early.json()).error.code).toBe("email_unverified");

    const token = await insertVerificationToken(u.email);
    await page.goto(`/verify-email?token=${token}`);
    await page.getByRole("button", { name: "Confirm my email" }).click();
    await expect(page.getByTestId("form-notice")).toContainText("confirmed");
    expect(await isVerified(u.email)).toBe(true);

    await page.goto("/");
    await expect(page.getByTestId("verify-banner")).toHaveCount(0); // gone, no re-login needed
    const id = await submitViaApi(page, "Now allowed");
    expect(id).toBeTruthy();
  });

  test("opening the link does not use it up: only pressing the button does", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u, "/", { verify: false });
    const token = await insertVerificationToken(u.email);

    // A mail scanner or link preview just fetches the page.
    const scanner = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    expect((await scanner.request.get(`/verify-email?token=${token}`)).status()).toBe(200);
    await scanner.close();
    expect(await isVerified(u.email)).toBe(false);

    await page.goto(`/verify-email?token=${token}`);
    await page.getByRole("button", { name: "Confirm my email" }).click();
    await expect(page.getByTestId("form-notice")).toBeVisible();
    expect(await isVerified(u.email)).toBe(true);
  });

  test("works from a browser where nobody is signed in", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u, "/", { verify: false });
    const token = await insertVerificationToken(u.email);

    const other = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    const op = await other.newPage();
    await op.goto(`/verify-email?token=${token}`);
    await op.getByRole("button", { name: "Confirm my email" }).click();
    await expect(op.getByTestId("form-notice")).toBeVisible();
    expect(await isVerified(u.email)).toBe(true);
    await other.close();
  });

  test("a used, expired, or made-up link is refused with a message", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u, "/", { verify: false });

    const expired = await insertVerificationToken(u.email, -1000);
    await page.goto(`/verify-email?token=${expired}`);
    await page.getByRole("button", { name: "Confirm my email" }).click();
    await expect(page.getByTestId("form-error")).toContainText("invalid or has expired");
    expect(await isVerified(u.email)).toBe(false);

    const anon = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    for (const token of ["nonsense", "", "../../etc/passwd"]) {
      const res = await anon.request.post("/api/v1/auth/email-verification/confirm", { data: { token } });
      expect(res.status(), token).toBe(422);
    }
    expect((await anon.request.post("/api/v1/auth/email-verification/confirm", { data: { token: "A".repeat(43) } })).status()).toBe(400);

    const good = await insertVerificationToken(u.email);
    expect((await anon.request.post("/api/v1/auth/email-verification/confirm", { data: { token: good } })).status()).toBe(200);
    expect((await anon.request.post("/api/v1/auth/email-verification/confirm", { data: { token: good } })).status()).toBe(400); // used
    await anon.close();

    await page.goto("/verify-email");
    await expect(page.getByText("missing its token")).toBeVisible();
  });

  test("the banner's resend button asks for a new link (rate limited), and is gone once verified", async ({ page }) => {
    const u = newUser();
    await signUp(page, u, "/", { verify: false });
    await page.goto("/");

    // The server has no mail provider in this test setup, so it reports the failure honestly.
    await page.getByRole("button", { name: "Send it again" }).click();
    await expect(page.getByTestId("verify-error")).toContainText("couldn't send");
    const first = await page.request.post("/api/v1/auth/email-verification/request");
    expect(first.status()).toBe(503);
    expect((await first.json()).error.code).toBe("mail_failed");

    // Spamming the endpoint hits the rate limit (5 an hour per account).
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await page.request.post("/api/v1/auth/email-verification/request")).status());
    expect(statuses).toContain(429);

    await db`UPDATE users SET email_verified_at = now() WHERE id = ${await userId(u.email)}`;
    const done = await page.request.post("/api/v1/auth/email-verification/request");
    expect(done.status()).toBe(200);
    expect(await done.json()).toEqual({ verified: true, sent: false });
  });

  test("changing your email address makes you unverified again", async ({ page }) => {
    const u = newUser();
    await signUp(page, u); // verified
    expect(await isVerified(u.email)).toBe(true);

    const res = await page.request.patch("/api/v1/me", { data: { email: `new-${u.email}`, currentPassword: u.password } });
    expect(res.status()).toBe(200);
    expect((await res.json()).user.emailVerified).toBe(false);
    expect(await isVerified(`new-${u.email}`)).toBe(false);

    await page.goto("/");
    await expect(page.getByTestId("verify-banner")).toContainText(`new-${u.email}`);
    // …and public features are blocked until it's confirmed.
    expect((await page.request.put("/api/v1/gallery/00000000-0000-4000-8000-000000000000/like")).status()).toBe(403);
  });
});
