import type { Browser } from "@playwright/test";
import { cleanup, db, expect, newUser, setRole, signIn, signUp, submissionIdFor, submitViaApi, test, uniqueTag, track } from "./helpers";

test.afterEach(async () => {
  await cleanup();
});

const guestContext = (browser: Browser, ip: string) => browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });

/** A fresh signed-in moderator in its own browser context. */
async function moderator(browser: Browser, ip: string) {
  const ctx = await guestContext(browser, ip);
  const page = await ctx.newPage();
  const mod = newUser();
  await signUp(page, mod);
  await setRole(mod.email, "moderator");
  return { ctx, page, mod };
}

test.describe("who may moderate", () => {
  test("guests are sent to sign in, plain users get a 403, and the API says the same", async ({ page, browser, ip }) => {
    await page.goto("/mod");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fmod/);

    const author = newUser();
    await signUp(page, author);
    const id = await submitViaApi(page, "Private until reviewed");
    expect((await page.goto("/mod"))?.status()).toBe(403);
    expect((await page.goto(`/mod/submissions/${id}`))?.status()).toBe(403);
    expect((await page.goto("/mod/log"))?.status()).toBe(403);

    // API, as a plain user.
    expect((await page.request.get("/api/v1/mod/submissions")).status()).toBe(403);
    expect((await page.request.get("/api/v1/mod/summary")).status()).toBe(403);
    expect((await page.request.get("/api/v1/mod/log")).status()).toBe(403);
    for (const action of ["approve", "reject", "unpublish"]) {
      const res = await page.request.post(`/api/v1/mod/submissions/${id}/${action}`, { data: { reason: "x" } });
      expect(res.status(), action).toBe(403);
    }
    const [row] = await db`SELECT status FROM submissions WHERE id = ${id}`;
    expect(row!.status).toBe("pending");

    // API, as a guest.
    const anon = await guestContext(browser, ip);
    expect((await anon.request.get("/api/v1/mod/submissions")).status()).toBe(401);
    expect((await anon.request.post(`/api/v1/mod/submissions/${id}/approve`)).status()).toBe(401);
    await anon.close();
  });

  test("a moderator's decisions are same-origin only", async ({ browser, ip }) => {
    const { ctx, page } = await moderator(browser, ip);
    const author = await guestContext(browser, ip);
    const authorPage = await author.newPage();
    await signUp(authorPage, newUser());
    const id = await submitViaApi(authorPage, "CSRF target");

    const cross = await page.request.post(`/api/v1/mod/submissions/${id}/approve`, { headers: { origin: "https://evil.example" } });
    expect(cross.status()).toBe(403);
    const [row] = await db`SELECT status FROM submissions WHERE id = ${id}`;
    expect(row!.status).toBe("pending");
    await ctx.close();
    await author.close();
  });
});

test.describe("reviewing", () => {
  test("approve through the UI: the work goes public and the author sees it", async ({ page, browser, ip }) => {
    const author = newUser();
    await signUp(page, author);
    const tag = uniqueTag();
    const id = await submitViaApi(page, "Golden hour", { tags: [tag] });
    await page.goto("/me/submissions");
    await expect(page.getByTestId("status-badge")).toHaveAttribute("data-status", "pending");

    const { ctx, page: mod } = await moderator(browser, ip);
    await mod.goto("/mod");
    const row = mod.getByTestId("queue-row").filter({ hasText: "Golden hour" });
    await expect(row).toBeVisible();
    await expect(row).toContainText(author.displayName);
    await row.getByRole("link", { name: "Golden hour" }).click();

    await expect(mod.getByRole("heading", { name: "Golden hour" })).toBeVisible();
    await expect(mod.getByTestId("author-record")).toContainText("1 submissions, 0 approved, 0 rejected");
    await expect(mod.getByTestId("no-history")).toBeVisible();

    // Not public yet.
    const pub = await guestContext(browser, ip);
    expect((await pub.request.get(`/api/v1/gallery/${id}`)).status()).toBe(404);

    await mod.getByRole("button", { name: "Approve" }).click();
    await expect(mod.getByTestId("status-badge")).toHaveAttribute("data-status", "approved");
    await expect(mod.getByTestId("history")).toContainText("approve");

    // Public now: the page, the API, and the image bytes.
    const item = await pub.request.get(`/api/v1/gallery/${id}`);
    expect(item.status()).toBe(200);
    const body = (await item.json()) as { item: { imageUrl: string; author: { displayName: string } } };
    expect((await pub.request.get(body.item.imageUrl)).status()).toBe(200);
    const pubPage = await pub.newPage();
    await pubPage.goto(`/gallery?tag=${tag}`);
    await expect(pubPage.getByText("Golden hour")).toBeVisible();

    // The author sees the outcome.
    await page.goto("/me/submissions");
    await expect(page.getByTestId("status-badge")).toHaveAttribute("data-status", "approved");

    await pub.close();
    await ctx.close();
  });

  test("reject needs a reason, which the author then sees; the work stays private", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const id = await submitViaApi(page, "Too blurry");

    const { ctx, page: mod } = await moderator(browser, ip);
    await mod.goto(`/mod/submissions/${id}`);
    await mod.getByRole("button", { name: "Reject…" }).click();
    const confirm = mod.getByRole("button", { name: "Confirm reject" });
    await expect(confirm).toBeDisabled(); // no reason yet
    await mod.getByLabel("Reason (shown to the author)").fill("Image is too blurry to read");
    await confirm.click();
    await expect(mod.getByTestId("status-badge")).toHaveAttribute("data-status", "rejected");
    await expect(mod.getByTestId("history")).toContainText("Image is too blurry to read");

    await page.goto(`/me/submissions/${id}`);
    await expect(page.getByTestId("status-badge")).toHaveAttribute("data-status", "rejected");
    await expect(page.getByTestId("status-reason")).toContainText("Image is too blurry to read");
    expect((await page.request.get(`/api/v1/gallery/${id}`)).status()).toBe(404);

    // A server-side reason check as well (not only the disabled button).
    const second = await submitViaApi(page, "Another");
    const api = await mod.request.post(`/api/v1/mod/submissions/${second}/reject`, { data: { reason: "   " } });
    expect(api.status()).toBe(422);
    expect((await api.json()).error.fields.reason).toBeTruthy();
    await ctx.close();
  });

  test("after a decision the reviewer is taken to the next waiting item", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const first = await submitViaApi(page, "First in line");
    await submitViaApi(page, "Second in line");

    // Other tests share the database, so "next" is the oldest waiting item overall, which may not
    // be ours. What matters is that the reviewer lands on a different pending submission.
    const { ctx, page: mod } = await moderator(browser, ip);
    await mod.goto(`/mod/submissions/${first}`);
    await mod.getByRole("button", { name: "Approve" }).click();
    await expect(mod.getByTestId("status-badge")).toHaveAttribute("data-status", "approved");
    await mod.getByTestId("next-link").click();
    await expect(mod).toHaveURL(/\/mod\/submissions\/[0-9a-f-]{36}$/);
    await expect(mod).not.toHaveURL(new RegExp(`${first}$`));
    // (Not asserting the next item's status: other tests decide items concurrently.)
    await expect(mod.getByTestId("status-badge")).toBeVisible();
    await ctx.close();
  });

  test("a moderator can't approve their own work, in the UI or the API", async ({ browser, ip }) => {
    const { ctx, page, mod } = await moderator(browser, ip);
    const id = await submitViaApi(page, "My own piece");

    await page.goto(`/mod/submissions/${id}`);
    await expect(page.getByTestId("self-review-note")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Reject…" })).toHaveCount(0);

    const res = await page.request.post(`/api/v1/mod/submissions/${id}/approve`);
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe("self_review");

    // They can still withdraw it like anyone, and the queue marks it as theirs.
    await page.goto("/mod");
    await expect(page.getByTestId("queue-row").filter({ hasText: "My own piece" })).toContainText("(you)");
    expect(await submissionIdFor(mod.email)).toBe(id);
    await ctx.close();
  });

  test("unpublishing removes work from the public gallery and tells the author why", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const id = await submitViaApi(page, "Taken down later");

    const { ctx, page: mod } = await moderator(browser, ip);
    await mod.goto(`/mod/submissions/${id}`);
    await mod.getByRole("button", { name: "Approve" }).click();
    await expect(mod.getByTestId("status-badge")).toHaveAttribute("data-status", "approved");

    const pub = await guestContext(browser, ip);
    const item = (await (await pub.request.get(`/api/v1/gallery/${id}`)).json()) as { item: { imageUrl: string } };
    expect((await pub.request.get(item.item.imageUrl)).status()).toBe(200);

    await mod.getByRole("button", { name: "Unpublish…" }).click();
    await mod.getByLabel("Reason (shown to the author)").fill("Reported as someone else's artwork");
    await mod.getByRole("button", { name: "Confirm unpublish" }).click();
    await expect(mod.getByTestId("status-badge")).toHaveAttribute("data-status", "unpublished");

    expect((await pub.request.get(`/api/v1/gallery/${id}`)).status()).toBe(404);
    expect((await pub.request.get(item.item.imageUrl)).status()).toBe(404);
    const pubPage = await pub.newPage();
    expect((await pubPage.goto(`/gallery/${id}`))?.status()).toBe(404);

    await page.goto(`/me/submissions/${id}`);
    await expect(page.getByTestId("status-reason")).toContainText("Reported as someone else's artwork");
    await pub.close();
    await ctx.close();
  });

  test("two moderators racing: the second sees a conflict message, not a double decision", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const id = await submitViaApi(page, "Contested");

    const a = await moderator(browser, ip);
    const b = await moderator(browser, ip);
    await a.page.goto(`/mod/submissions/${id}`);
    await b.page.goto(`/mod/submissions/${id}`); // both loaded while it is pending

    await a.page.getByRole("button", { name: "Approve" }).click();
    await expect(a.page.getByTestId("status-badge")).toHaveAttribute("data-status", "approved");

    await b.page.getByRole("button", { name: "Approve" }).click();
    await expect(b.page.getByTestId("form-error")).toContainText("already approved");
    await expect(b.page.getByTestId("status-badge")).toHaveAttribute("data-status", "approved");
    const rows = await db`SELECT 1 FROM moderation_actions WHERE target_id = ${id}`;
    expect(rows).toHaveLength(1);
    await a.ctx.close();
    await b.ctx.close();
  });

  test("a withdrawal beats a moderator who loaded the page earlier", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const id = await submitViaApi(page, "Changed my mind");
    const { ctx, page: mod } = await moderator(browser, ip);
    await mod.goto(`/mod/submissions/${id}`);

    await page.goto("/me/submissions");
    await page.getByRole("button", { name: "Withdraw" }).click();
    await page.getByRole("button", { name: "Yes, withdraw" }).click();
    await expect(page.getByTestId("status-badge")).toHaveAttribute("data-status", "withdrawn");

    await mod.getByRole("button", { name: "Approve" }).click();
    await expect(mod.getByTestId("form-error")).toBeVisible();
    await expect(mod.getByTestId("status-badge")).toHaveAttribute("data-status", "withdrawn");
    expect((await mod.request.get(`/api/v1/gallery/${id}`)).status()).toBe(404);
    await ctx.close();
  });
});

test.describe("the moderation log", () => {
  test("lists every decision with who made it and why", async ({ page, browser, ip }) => {
    await signUp(page, newUser());
    const a = await submitViaApi(page, "Log approve");
    const b = await submitViaApi(page, "Log reject");

    const { ctx, page: mod, mod: who } = await moderator(browser, ip);
    await mod.goto(`/mod/submissions/${a}`);
    await mod.getByRole("button", { name: "Approve" }).click();
    await expect(mod.getByTestId("status-badge")).toHaveAttribute("data-status", "approved");
    await mod.goto(`/mod/submissions/${b}`);
    await mod.getByRole("button", { name: "Reject…" }).click();
    await mod.getByLabel("Reason (shown to the author)").fill("Not suitable");
    await mod.getByRole("button", { name: "Confirm reject" }).click();
    await expect(mod.getByTestId("status-badge")).toHaveAttribute("data-status", "rejected");

    await mod.goto("/mod/log");
    const rows = mod.getByTestId("log-row").filter({ hasText: who.displayName });
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("reject");
    await expect(rows.first()).toContainText("Not suitable");
    await expect(rows.nth(1)).toContainText("approve");

    const api = await mod.request.get("/api/v1/mod/log?action=reject");
    const json = (await api.json()) as { items: Array<{ targetId: string }> };
    expect(json.items.map((i) => i.targetId)).toContain(b);
    await ctx.close();
  });

  test("a returning moderator can sign in and see the queue count", async ({ page, browser, ip }) => {
    const { ctx, mod } = await moderator(browser, ip);
    await ctx.close();
    await track(mod.email);
    await signIn(page, mod, "/mod");
    await expect(page.getByRole("heading", { name: "Moderation" })).toBeVisible();
    await expect(page.getByTestId("pending-count")).toBeVisible();
  });
});
