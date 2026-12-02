import { approve, cleanup, db, expect, insertResetToken, newUser, PASSWORD, setRole, signIn, signUp, submitViaApi, test, track } from "./helpers";

test.afterEach(async () => {
  await cleanup();
});

test.describe("registration and sign-out", () => {
  test("register, see the header update, sign out", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    await expect(page.getByRole("link", { name: "Projects" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Moderation" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Projects" })).toHaveCount(0);

    // The server really ended the session, not just the UI.
    expect((await page.request.get("/api/v1/me")).status()).toBe(401);
  });

  test("duplicate email and display name are reported beside the field", async ({ page, context }) => {
    const u = newUser();
    await signUp(page, u);
    await context.clearCookies();

    await page.goto("/sign-in?mode=signup");
    await page.getByLabel("Email").fill(u.email.toUpperCase());
    await page.getByLabel("Display name").fill("someone_else_1");
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("An account with that email already exists.")).toBeVisible();

    await page.getByLabel("Email").fill(newUser().email);
    await page.getByLabel("Display name").fill(u.displayName.toUpperCase());
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("That display name is taken.")).toBeVisible();
  });

  test("validation errors show per field and nothing is created", async ({ page }) => {
    await page.goto("/sign-in?mode=signup");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByLabel("Display name").fill("a b");
    await page.getByLabel("Password").fill("short");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Enter a valid email address.")).toBeVisible();
    await expect(page.getByText("Use only letters, numbers, underscores, and hyphens.")).toBeVisible();
    await expect(page.getByText("Password must be at least 10 characters.")).toBeVisible();
    await expect(page.getByTestId("header-user")).toHaveCount(0);
  });
});

test.describe("sign-in", () => {
  test("wrong password and unknown email give the same message", async ({ page, context }) => {
    const u = newUser();
    await signUp(page, u);
    await context.clearCookies();

    await signIn(page, { ...u, password: "definitely-wrong-1" });
    const wrong = await page.getByTestId("form-error").textContent();
    await signIn(page, { ...newUser(), password: PASSWORD });
    const unknown = await page.getByTestId("form-error").textContent();

    expect(wrong).toBe("Incorrect email or password.");
    expect(unknown).toBe(wrong);
  });

  test("a protected page sends guests to sign in, then returns them", async ({ page, context }) => {
    const u = newUser();
    await signUp(page, u);
    await context.clearCookies();

    await page.goto("/me/settings");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fme%2Fsettings/);
    await page.getByLabel("Email").fill(u.email);
    await page.getByLabel("Password").fill(u.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/me\/settings$/);
    await expect(page.getByRole("heading", { name: "Account settings" })).toBeVisible();
  });

  test("the next parameter cannot redirect off-site", async ({ page, context }) => {
    const u = newUser();
    await signUp(page, u);
    await context.clearCookies();

    for (const evil of ["https://evil.example/", "//evil.example/", "/\\evil.example"]) {
      await signIn(page, u, evil);
      await expect(page.getByTestId("header-user")).toBeVisible();
      expect(new URL(page.url()).origin).toBe("http://localhost:3000");
      await context.clearCookies();
    }
  });

  test("an already signed-in visitor skips the sign-in page", async ({ page }) => {
    await signUp(page, newUser());
    await page.goto("/sign-in?next=/editor");
    await expect(page).toHaveURL(/\/editor$/);
  });
});

test.describe("session cookie", () => {
  test("is HttpOnly, SameSite=Lax, path /, and unreadable from scripts", async ({ page, context }) => {
    await signUp(page, newUser());
    // Dev uses "mf_session"; a production build uses the stricter "__Host-mf_session".
    const cookie = (await context.cookies()).find((c) => c.name.endsWith("mf_session"));
    expect(cookie).toBeDefined();
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
    expect(cookie!.secure).toBe(cookie!.name.startsWith("__Host-")); // __Host- requires Secure
    expect(cookie!.expires).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);
    expect(await page.evaluate(() => document.cookie)).not.toContain("mf_session");
  });

  test("the raw token is not stored in the database", async ({ page, context }) => {
    await signUp(page, newUser());
    const token = (await context.cookies()).find((c) => c.name.endsWith("mf_session"))!.value;
    const rows = await db`SELECT id FROM sessions WHERE id = ${token}`;
    expect(rows).toHaveLength(0);
  });
});

test.describe("API behaviour", () => {
  test("GET /me is 401 for guests, and never leaks the hash for users", async ({ page }) => {
    expect((await page.request.get("/api/v1/me")).status()).toBe(401);

    const u = newUser();
    await signUp(page, u);
    const res = await page.request.get("/api/v1/me");
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toBe("no-store");
    const body = await res.json();
    expect(body.user).toMatchObject({ email: u.email, displayName: u.displayName, role: "user" });
    expect(JSON.stringify(body)).not.toMatch(/password|argon2/i);
  });

  test("state-changing requests from another site are refused", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    const res = await page.request.post("/api/v1/auth/logout", { headers: { "sec-fetch-site": "cross-site" } });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe("cross_origin");
    expect((await page.request.get("/api/v1/me")).status()).toBe(200); // still signed in

    const viaOrigin = await page.request.patch("/api/v1/me", {
      headers: { origin: "https://evil.example" },
      data: { displayName: "hacked_name" },
    });
    expect(viaOrigin.status()).toBe(403);
  });

  test("malformed bodies get clean 4xx errors, not 500s", async ({ page }) => {
    // A Buffer is sent as-is; a string would be JSON-encoded by Playwright into valid JSON.
    const bad = await page.request.post("/api/v1/auth/login", {
      headers: { "content-type": "application/json" },
      data: Buffer.from("{not json"),
    });
    expect(bad.status()).toBe(400);
    expect((await bad.json()).error.code).toBe("invalid_json");

    const invalid = await page.request.post("/api/v1/auth/login", { data: { email: 1, password: [] } });
    expect(invalid.status()).toBe(422);
    expect((await invalid.json()).error.code).toBe("validation_error");

    const huge = await page.request.post("/api/v1/auth/login", { data: { email: "a@b.co", password: "x".repeat(70_000) } });
    expect(huge.status()).toBe(400);
  });

  test("repeated wrong passwords are rate limited", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    await page.request.post("/api/v1/auth/logout");

    let last = 0;
    for (let i = 0; i < 11; i++) {
      const res = await page.request.post("/api/v1/auth/login", { data: { email: u.email, password: `wrong-guess-${i}` } });
      last = res.status();
      if (i < 10) expect(last).toBe(401);
    }
    expect(last).toBe(429);

    // Even the correct password is refused while limited, which is what stops guessing.
    const blocked = await page.request.post("/api/v1/auth/login", { data: { email: u.email, password: u.password } });
    expect(blocked.status()).toBe(429);
    expect(Number(blocked.headers()["retry-after"])).toBeGreaterThan(0);
  });
});

test.describe("roles", () => {
  test("guests are sent to sign in; users get a real 403; roles unlock pages and links", async ({ page }) => {
    await page.goto("/mod");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fmod/);

    const u = newUser();
    await signUp(page, u);

    const asUser = await page.goto("/mod");
    expect(asUser?.status()).toBe(403);
    await expect(page.getByRole("heading", { name: "Forbidden" })).toBeVisible();
    expect((await page.goto("/admin"))?.status()).toBe(403);

    await setRole(u.email, "moderator");
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Moderation" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
    expect((await page.goto("/mod"))?.status()).toBe(200);
    expect((await page.goto("/admin"))?.status()).toBe(403);

    await setRole(u.email, "admin");
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Admin" })).toBeVisible();
    expect((await page.goto("/admin"))?.status()).toBe(200);
    expect((await page.goto("/mod"))?.status()).toBe(200);
  });

  test("a demotion takes effect on the very next request", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    await setRole(u.email, "admin");
    expect((await page.goto("/admin"))?.status()).toBe(200);
    await setRole(u.email, "user");
    expect((await page.goto("/admin"))?.status()).toBe(403);
  });
});

test.describe("settings", () => {
  test("changing the password signs out the other device but not this one", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);

    const otherCtx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    const other = await otherCtx.newPage();
    await signIn(other, u, "/me/settings");
    await expect(other.getByRole("heading", { name: "Account settings" })).toBeVisible();

    await page.goto("/me/settings");
    const form = page.getByRole("form", { name: "Change password" });
    await form.getByLabel("Current password").fill(u.password);
    await form.getByLabel("New password", { exact: true }).fill("a-brand-new-password");
    await form.getByLabel("Confirm new password").fill("a-brand-new-password");
    await form.getByRole("button", { name: "Change password" }).click();
    await expect(form.getByTestId("form-notice")).toContainText("Password changed");

    await page.reload();
    await expect(page.getByRole("heading", { name: "Account settings" })).toBeVisible(); // still signed in
    await other.goto("/me/settings");
    await expect(other).toHaveURL(/\/sign-in/); // kicked out
    await otherCtx.close();

    await page.request.post("/api/v1/auth/logout");
    const old = await page.request.post("/api/v1/auth/login", { data: { email: u.email, password: u.password } });
    expect(old.status()).toBe(401);
    const fresh = await page.request.post("/api/v1/auth/login", { data: { email: u.email, password: "a-brand-new-password" } });
    expect(fresh.status()).toBe(200);
  });

  test("a wrong current password is rejected with a field error", async ({ page }) => {
    await signUp(page, newUser());
    await page.goto("/me/settings");
    const form = page.getByRole("form", { name: "Change password" });
    await form.getByLabel("Current password").fill("not-my-password");
    await form.getByLabel("New password", { exact: true }).fill("a-brand-new-password");
    await form.getByLabel("Confirm new password").fill("a-brand-new-password");
    await form.getByRole("button", { name: "Change password" }).click();
    await expect(form.getByText("That password is incorrect.")).toBeVisible();
  });

  test("mismatched confirmation never reaches the server", async ({ page }) => {
    await signUp(page, newUser());
    await page.goto("/me/settings");
    const form = page.getByRole("form", { name: "Change password" });
    await form.getByLabel("Current password").fill(PASSWORD);
    await form.getByLabel("New password", { exact: true }).fill("a-brand-new-password");
    await form.getByLabel("Confirm new password").fill("something-different-1");
    await form.getByRole("button", { name: "Change password" }).click();
    await expect(form.getByText("Passwords don't match.")).toBeVisible();
  });

  test("changing display name works; changing email needs the password", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    await page.goto("/me/settings");
    const form = page.getByRole("form", { name: "Profile" });

    await form.getByLabel("Display name").fill("renamed_person");
    await form.getByRole("button", { name: "Save profile" }).click();
    await expect(form.getByTestId("form-notice")).toHaveText("Profile updated.");
    await expect(page.getByTestId("header-user")).toHaveText("renamed_person");

    const newEmail = newUser().email;
    await form.getByLabel("Email").fill(newEmail);
    await form.getByRole("button", { name: "Save profile" }).click();
    await expect(form.getByText("Enter your password.")).toBeVisible();
    await form.getByLabel("Current password").fill(PASSWORD);
    await form.getByRole("button", { name: "Save profile" }).click();
    await expect(form.getByTestId("form-notice")).toHaveText("Profile updated.");
    await track(newEmail);
  });

  test("deleting the account signs out and blocks future sign-in", async ({ page, context }) => {
    const u = newUser();
    await signUp(page, u);
    await page.goto("/me/settings");
    const form = page.getByRole("form", { name: "Delete account" });

    await form.getByLabel("Password").fill("not-my-password");
    await form.getByLabel("I understand").check();
    await form.getByRole("button", { name: "Delete my account" }).click();
    await expect(form.getByText("That password is incorrect.")).toBeVisible();

    await form.getByLabel("Password").fill(u.password);
    await form.getByRole("button", { name: "Delete my account" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();

    await context.clearCookies();
    const res = await page.request.post("/api/v1/auth/login", { data: { email: u.email, password: u.password } });
    expect(res.status()).toBe(401);
  });

  test("deleting the account also removes the person's published work from the gallery", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);
    const title = `Erase me ${Date.now()}`;
    const id = await submitViaApi(page, title);
    await approve(id);

    const visitor = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    expect((await visitor.request.get(`/gallery/${id}`)).status()).toBe(200);

    await page.goto("/me/settings");
    const form = page.getByRole("form", { name: "Delete account" });
    await expect(form).toContainText("permanently deletes your projects");
    await form.getByLabel("Password").fill(u.password);
    await form.getByLabel("I understand").check();
    await form.getByRole("button", { name: "Delete my account" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();

    expect((await visitor.request.get(`/gallery/${id}`)).status()).toBe(404);
    const list = await visitor.request.get("/gallery");
    expect(await list.text()).not.toContain(title);
    await visitor.close();
  });

  test("the delete form insists on the confirmation box", async ({ page }) => {
    await signUp(page, newUser());
    await page.goto("/me/settings");
    const form = page.getByRole("form", { name: "Delete account" });
    await form.getByLabel("Password").fill(PASSWORD);
    await form.getByRole("button", { name: "Delete my account" }).click();
    await expect(form.getByText("Tick the box to confirm.")).toBeVisible();
    await expect(page.getByTestId("header-user")).toBeVisible();
  });
});

test.describe("password reset", () => {
  test("the request page gives the same answer for known and unknown emails", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    await page.request.post("/api/v1/auth/logout");

    const message = async (email: string) => {
      await page.goto("/forgot-password");
      await page.getByLabel("Email").fill(email);
      await page.getByRole("button", { name: "Send reset link" }).click();
      return page.getByTestId("form-notice").textContent();
    };
    expect(await message(u.email)).toBe(await message("nobody-here@example.test"));
  });

  test("a valid link sets a new password, signs out everywhere, and works only once", async ({ page, browser, ip }) => {
    const u = newUser();
    await signUp(page, u);
    const token = await insertResetToken(u.email);

    const guest = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
    const gp = await guest.newPage();
    await gp.goto(`/reset-password?token=${token}`);
    await gp.getByLabel("New password", { exact: true }).fill("reset-to-this-pass");
    await gp.getByLabel("Confirm new password").fill("reset-to-this-pass");
    await gp.getByRole("button", { name: "Change password" }).click();
    await expect(gp.getByTestId("form-notice")).toContainText("Your password has been changed");

    await page.goto("/me/settings");
    await expect(page).toHaveURL(/\/sign-in/); // the original session was revoked

    await signIn(gp, { ...u, password: "reset-to-this-pass" });
    await expect(gp.getByTestId("header-user")).toBeVisible();

    await gp.goto(`/reset-password?token=${token}`);
    await gp.getByLabel("New password", { exact: true }).fill("second-try-password");
    await gp.getByLabel("Confirm new password").fill("second-try-password");
    await gp.getByRole("button", { name: "Change password" }).click();
    await expect(gp.getByTestId("form-error")).toHaveText("This reset link is invalid or has expired.");
    await guest.close();
  });

  test("a link without a token explains itself", async ({ page }) => {
    await page.goto("/reset-password");
    await expect(page.getByText("missing its token")).toBeVisible();
  });

  test("reset tokens belonging to a deleted user stop working", async ({ page }) => {
    const u = newUser();
    await signUp(page, u);
    const token = await insertResetToken(u.email);
    await page.goto("/me/settings");
    const form = page.getByRole("form", { name: "Delete account" });
    await form.getByLabel("Password").fill(u.password);
    await form.getByLabel("I understand").check();
    await form.getByRole("button", { name: "Delete my account" }).click();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();

    const res = await page.request.post("/api/v1/auth/password-reset/confirm", { data: { token, newPassword: "whatever-long-pass" } });
    expect(res.status()).toBe(400);
  });
});
