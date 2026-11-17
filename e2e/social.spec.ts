import type { Browser, Page } from "@playwright/test";
import { approve, cleanup, db, expect, newUser, setRole, signUp, submitViaApi, test, uniqueTag, userId } from "./helpers";

test.afterEach(async () => {
  await cleanup();
});

const guestContext = (browser: Browser, ip: string) => browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });

/** A signed-in user in its own browser context. */
async function person(browser: Browser, ip: string, role?: "moderator") {
  const ctx = await guestContext(browser, ip);
  const page = await ctx.newPage();
  const user = newUser();
  await signUp(page, user);
  if (role) await setRole(user.email, role);
  return { ctx, page, user };
}

/** A published piece by a fresh author (approved directly, as moderation is covered elsewhere). */
async function publishedPiece(browser: Browser, ip: string, name = "Sunset") {
  const author = await person(browser, ip);
  const tag = uniqueTag();
  // Unique, so tests running in parallel never find each other's reports or cards by title.
  const title = `${name} ${tag.slice(4)}`;
  const id = await submitViaApi(author.page, title, { tags: [tag] });
  await approve(id);
  return { ...author, id, tag, title };
}

const counts = async (id: string) => {
  const [r] = await db`SELECT like_count, comment_count FROM submissions WHERE id = ${id}`;
  return { likes: r!.like_count as number, comments: r!.comment_count as number };
};

const postComment = async (page: Page, text: string) => {
  await page.getByLabel("Add a comment").fill(text);
  await page.getByRole("button", { name: "Post comment" }).click();
};

test.describe("likes", () => {
  test("guests see the count and a sign-in prompt; users like and unlike, and it persists", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const guest = await guestContext(browser, ip);
    const gp = await guest.newPage();
    await gp.goto(`/gallery/${piece.id}`);
    await expect(gp.getByTestId("like-count")).toContainText("0");
    await expect(gp.getByRole("link", { name: "Sign in to like" })).toBeVisible();
    await expect(gp.getByTestId("like-button")).toHaveCount(0);

    const fan = await person(browser, ip);
    await fan.page.goto(`/gallery/${piece.id}`);
    const button = fan.page.getByTestId("like-button");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(fan.page.getByTestId("like-count")).toHaveText("1");

    await fan.page.reload();
    await expect(fan.page.getByTestId("like-button")).toHaveAttribute("aria-pressed", "true"); // remembered
    await gp.reload();
    await expect(gp.getByTestId("like-count")).toContainText("1"); // visible to everyone

    // The gallery card shows the count too.
    await gp.goto(`/gallery?tag=${piece.tag}`);
    await expect(gp.getByTestId("card-counts")).toContainText("♥ 1");

    await fan.page.getByTestId("like-button").click();
    await expect(fan.page.getByTestId("like-count")).toHaveText("0");
    expect(await counts(piece.id)).toEqual({ likes: 0, comments: 0 });
    await guest.close();
    await fan.ctx.close();
    await piece.ctx.close();
  });

  test("the API is idempotent, needs sign-in, same-origin, and an approved target", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const fan = await person(browser, ip);
    const url = `/api/v1/gallery/${piece.id}/like`;

    const anon = await guestContext(browser, ip);
    expect((await anon.request.put(url)).status()).toBe(401);
    expect((await fan.page.request.put(url, { headers: { origin: "https://evil.example" } })).status()).toBe(403);

    for (let i = 0; i < 3; i++) expect(await (await fan.page.request.put(url)).json()).toEqual({ liked: true, likeCount: 1 });
    for (let i = 0; i < 2; i++) expect(await (await fan.page.request.delete(url)).json()).toEqual({ liked: false, likeCount: 0 });

    // A pending submission can't be liked, and the response doesn't reveal that it exists.
    const waiting = await submitViaApi(piece.page, "Not yet");
    const res = await fan.page.request.put(`/api/v1/gallery/${waiting}/like`);
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual((await (await fan.page.request.put("/api/v1/gallery/00000000-0000-4000-8000-000000000000/like")).json()));
    expect((await counts(waiting)).likes).toBe(0);
    await anon.close();
    await fan.ctx.close();
    await piece.ctx.close();
  });
});

test.describe("comments", () => {
  test("post, display as plain text, and delete your own into a tombstone", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const guest = await guestContext(browser, ip);
    const gp = await guest.newPage();
    await gp.goto(`/gallery/${piece.id}`);
    await expect(gp.getByTestId("no-comments")).toBeVisible();
    await expect(gp.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
    await expect(gp.getByLabel("Add a comment")).toHaveCount(0);

    const a = await person(browser, ip);
    await a.page.goto(`/gallery/${piece.id}`);
    const post = a.page.getByRole("button", { name: "Post comment" });
    await expect(post).toBeDisabled(); // nothing written yet

    const nasty = `<b>bold?</b> <img src=x onerror="window.__pwned=1"> & "quotes"`;
    await postComment(a.page, nasty);
    const comment = a.page.getByTestId("comment");
    await expect(comment).toContainText(nasty); // shown literally, not interpreted
    await expect(comment).toContainText(a.user.displayName);
    await expect(a.page.getByTestId("comment-count")).toHaveText("1");
    expect(await a.page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    expect(await a.page.locator("[data-testid=comment] b").count()).toBe(0);

    // Others see it, but can only report it, not delete it.
    await gp.reload();
    await expect(gp.getByTestId("comment")).toContainText("bold?");
    const b = await person(browser, ip);
    await b.page.goto(`/gallery/${piece.id}`);
    await expect(b.page.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await expect(b.page.getByTestId("report-comment")).toBeVisible();

    // The author deletes: confirm step, then a tombstone with no text.
    await a.page.getByRole("button", { name: "Delete", exact: true }).click();
    await a.page.getByRole("button", { name: "Yes, delete" }).click();
    await expect(a.page.getByTestId("tombstone")).toHaveText("[deleted by its author]");
    await expect(a.page.getByTestId("comment-count")).toHaveText("0");
    await gp.reload();
    await expect(gp.getByTestId("tombstone")).toBeVisible();
    expect(await gp.content()).not.toContain("bold?");

    for (const c of [guest, a.ctx, b.ctx, piece.ctx]) await c.close();
  });

  test("API: needs sign-in, validates length and content, and 404s on non-public work", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const a = await person(browser, ip);
    const url = `/api/v1/gallery/${piece.id}/comments`;

    const anon = await guestContext(browser, ip);
    expect((await anon.request.post(url, { data: { body: "hi" } })).status()).toBe(401);
    expect((await a.page.request.post(url, { data: { body: "hi" }, headers: { origin: "https://evil.example" } })).status()).toBe(403);

    for (const body of ["", "   ", "x".repeat(1001), "nul\u0000byte", 5, undefined]) {
      const res = await a.page.request.post(url, { data: { body } });
      expect(res.status(), JSON.stringify(body)?.slice(0, 20)).toBe(422);
      expect((await res.json()).error.fields.body).toBeTruthy();
    }
    expect((await a.page.request.post(url, { data: { body: "x".repeat(1000) } })).status()).toBe(201);
    expect((await counts(piece.id)).comments).toBe(1);

    const waiting = await submitViaApi(piece.page, "Not yet public");
    expect((await a.page.request.post(`/api/v1/gallery/${waiting}/comments`, { data: { body: "hi" } })).status()).toBe(404);
    expect((await anon.request.get(`/api/v1/gallery/${waiting}/comments`)).status()).toBe(404);

    // Public listing never exposes author ids or emails.
    const list = JSON.stringify(await (await anon.request.get(url)).json());
    expect(list).not.toContain(await userId(a.user.email));
    expect(list).not.toContain(a.user.email);
    await anon.close();
    await a.ctx.close();
    await piece.ctx.close();
  });

  test("someone else's comment can't be deleted through the API", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const a = await person(browser, ip);
    const b = await person(browser, ip);
    const created = await a.page.request.post(`/api/v1/gallery/${piece.id}/comments`, { data: { body: "mine" } });
    const id = (await created.json()).comment.id as string;

    expect((await b.page.request.delete(`/api/v1/comments/${id}`)).status()).toBe(404);
    expect((await counts(piece.id)).comments).toBe(1);
    expect((await a.page.request.delete(`/api/v1/comments/${id}`)).status()).toBe(200);
    expect((await counts(piece.id)).comments).toBe(0);
    for (const c of [a.ctx, b.ctx, piece.ctx]) await c.close();
  });
});

test.describe("reports and moderation", () => {
  test("report a comment, the moderator removes it, and the public sees a tombstone", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const rude = await person(browser, ip);
    const reporter = await person(browser, ip);
    const mod = await person(browser, ip, "moderator");
    await rude.page.request.post(`/api/v1/gallery/${piece.id}/comments`, { data: { body: "you are all terrible" } });

    await reporter.page.goto(`/gallery/${piece.id}`);
    await reporter.page.getByTestId("report-comment").click();
    const send = reporter.page.getByRole("button", { name: "Send report" });
    await expect(send).toBeDisabled(); // a reason must be chosen
    await reporter.page.getByLabel("Why are you reporting this?").selectOption("inappropriate");
    await reporter.page.getByLabel("Details (optional)").fill("abusive");
    await send.click();
    await expect(reporter.page.getByTestId("form-notice")).toContainText("A moderator will take a look");

    await mod.page.goto("/mod/reports");
    const row = mod.page.getByTestId("report-row").filter({ hasText: "you are all terrible" });
    await expect(row).toBeVisible();
    await row.getByRole("link", { name: "Review" }).click();
    await expect(mod.page.getByTestId("reported-comment")).toHaveText("you are all terrible");
    await expect(mod.page.getByTestId("report-note")).toContainText("abusive");

    await mod.page.getByRole("button", { name: "Remove comment…" }).click();
    const confirm = mod.page.getByRole("button", { name: "Confirm: remove comment" });
    await expect(confirm).toBeDisabled();
    await mod.page.getByLabel(/Reason/).fill("Abusive towards others");
    await confirm.click();
    await expect(mod.page.getByTestId("report-status")).toHaveAttribute("data-status", "actioned");
    await expect(mod.page.getByTestId("comment-status")).toHaveText("removed");
    await expect(mod.page.getByTestId("history")).toContainText("Abusive towards others");
    // The moderator can still read it; the public cannot.

    const pub = await guestContext(browser, ip);
    const pp = await pub.newPage();
    await pp.goto(`/gallery/${piece.id}`);
    await expect(pp.getByTestId("tombstone")).toHaveText("[removed by a moderator]");
    expect(await pp.content()).not.toContain("you are all terrible");
    const api = JSON.stringify(await (await pub.request.get(`/api/v1/gallery/${piece.id}/comments`)).json());
    expect(api).not.toContain("you are all terrible");
    expect((await counts(piece.id)).comments).toBe(0);

    // Reporting the removed comment again is a 404.
    const [c] = await db`SELECT id FROM comments WHERE submission_id = ${piece.id}`;
    expect((await reporter.page.request.post(`/api/v1/comments/${c!.id}/reports`, { data: { category: "spam" } })).status()).toBe(404);

    await mod.page.goto("/mod/log");
    await expect(mod.page.getByTestId("log-row").filter({ hasText: "remove_comment" })).toContainText("Abusive towards others");
    for (const x of [pub, rude.ctx, reporter.ctx, mod.ctx, piece.ctx]) await x.close();
  });

  test("report a submission: duplicates are refused, a dismissal keeps it up", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const reporter = await person(browser, ip);
    const mod = await person(browser, ip, "moderator");

    await reporter.page.goto(`/gallery/${piece.id}`);
    await reporter.page.getByTestId("report-submission").click();
    await reporter.page.getByLabel("Why are you reporting this?").selectOption("spam");
    await reporter.page.getByRole("button", { name: "Send report" }).click();
    await expect(reporter.page.getByTestId("form-notice")).toBeVisible();

    const again = await reporter.page.request.post(`/api/v1/gallery/${piece.id}/reports`, { data: { category: "other" } });
    expect(again.status()).toBe(409);
    expect((await again.json()).error.code).toBe("already_reported");
    // Bad input is rejected with field messages.
    const bad = await reporter.page.request.post(`/api/v1/gallery/${piece.id}/reports`, { data: { category: "nonsense" } });
    expect(bad.status()).toBe(422);

    // The author never sees a report button on their own work.
    await piece.page.goto(`/gallery/${piece.id}`);
    await expect(piece.page.getByTestId("report-item")).toHaveCount(0);

    await mod.page.goto("/mod/reports");
    await mod.page.getByTestId("report-row").filter({ hasText: piece.title }).getByRole("link", { name: "Review" }).click();
    await mod.page.getByRole("button", { name: "Dismiss" }).click();
    await expect(mod.page.getByTestId("report-status")).toHaveAttribute("data-status", "dismissed");
    expect((await piece.page.request.get(`/api/v1/gallery/${piece.id}`)).status()).toBe(200); // still public
    for (const x of [reporter.ctx, mod.ctx, piece.ctx]) await x.close();
  });

  test("acting on a submission report unpublishes it and settles every report on it", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip, "Disputed");
    const r1 = await person(browser, ip);
    const r2 = await person(browser, ip);
    const mod = await person(browser, ip, "moderator");
    for (const r of [r1, r2]) {
      const res = await r.page.request.post(`/api/v1/gallery/${piece.id}/reports`, { data: { category: "copyright", note: "not theirs" } });
      expect(res.status()).toBe(201);
    }

    await mod.page.goto("/mod/reports");
    const rows = mod.page.getByTestId("report-row").filter({ hasText: piece.title });
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("+1 more open");
    await rows.first().getByRole("link", { name: "Review" }).click();
    await expect(mod.page.getByTestId("other-reports")).toBeVisible();

    await mod.page.getByRole("button", { name: "Unpublish submission…" }).click();
    await mod.page.getByLabel(/Reason/).fill("Copyright claim upheld");
    await mod.page.getByRole("button", { name: /Confirm: unpublish submission/ }).click();
    await expect(mod.page.getByTestId("report-status")).toHaveAttribute("data-status", "actioned");

    const pub = await guestContext(browser, ip);
    expect((await pub.request.get(`/api/v1/gallery/${piece.id}`)).status()).toBe(404);
    const open = await db`SELECT 1 FROM reports WHERE submission_id = ${piece.id} AND status = 'open'`;
    expect(open).toHaveLength(0);
    await piece.page.goto(`/me/submissions/${piece.id}`);
    await expect(piece.page.getByTestId("status-reason")).toContainText("Copyright claim upheld");
    for (const x of [pub, r1.ctx, r2.ctx, mod.ctx, piece.ctx]) await x.close();
  });

  test("a moderator can remove a comment straight from the page", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const a = await person(browser, ip);
    const mod = await person(browser, ip, "moderator");
    await a.page.request.post(`/api/v1/gallery/${piece.id}/comments`, { data: { body: "spam spam spam" } });

    await mod.page.goto(`/gallery/${piece.id}`);
    await mod.page.getByRole("button", { name: "Remove (moderator)…" }).click();
    await mod.page.getByLabel("Reason").fill("Spam");
    await mod.page.getByRole("button", { name: "Confirm remove" }).click();
    await expect(mod.page.getByTestId("tombstone")).toHaveText("[removed by a moderator]");

    // Ordinary users never see that control.
    await a.page.goto(`/gallery/${piece.id}`);
    await expect(a.page.getByRole("button", { name: /Remove \(moderator\)/ })).toHaveCount(0);
    for (const x of [a.ctx, mod.ctx, piece.ctx]) await x.close();
  });

  test("moderation endpoints for reports are moderators-only, and same-origin", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const user = await person(browser, ip);
    const mod = await person(browser, ip, "moderator");
    const rep = await user.page.request.post(`/api/v1/gallery/${piece.id}/reports`, { data: { category: "spam" } });
    const reportId = (await rep.json()).report.id as string;

    const anon = await guestContext(browser, ip);
    expect((await anon.request.get("/api/v1/mod/reports")).status()).toBe(401);
    expect((await user.page.request.get("/api/v1/mod/reports")).status()).toBe(403);
    expect((await user.page.request.get(`/api/v1/mod/reports/${reportId}`)).status()).toBe(403);
    expect((await user.page.request.post(`/api/v1/mod/reports/${reportId}/dismiss`)).status()).toBe(403);
    expect((await user.page.request.post(`/api/v1/mod/reports/${reportId}/action`, { data: { effect: "unpublish_submission", reason: "x" } })).status()).toBe(403);
    expect((await user.page.goto("/mod/reports"))?.status()).toBe(403);
    expect((await user.page.goto(`/mod/reports/${reportId}`))?.status()).toBe(403);

    expect((await mod.page.request.post(`/api/v1/mod/reports/${reportId}/dismiss`, { headers: { origin: "https://evil.example" } })).status()).toBe(403);
    // The wrong effect for the target, and a missing reason, are validation errors, not actions.
    expect((await mod.page.request.post(`/api/v1/mod/reports/${reportId}/action`, { data: { effect: "remove_comment", reason: "x" } })).status()).toBe(422);
    expect((await mod.page.request.post(`/api/v1/mod/reports/${reportId}/action`, { data: { effect: "unpublish_submission", reason: " " } })).status()).toBe(422);
    const [row] = await db`SELECT status FROM reports WHERE id = ${reportId}`;
    expect(row!.status).toBe("open");
    // An empty body is fine for dismiss.
    expect((await mod.page.request.post(`/api/v1/mod/reports/${reportId}/dismiss`)).status()).toBe(200);
    await anon.close();
    for (const x of [user.ctx, mod.ctx, piece.ctx]) await x.close();
  });

  test("suspended users can't like, comment, or report, but can delete their own comment", async ({ browser, ip }) => {
    const piece = await publishedPiece(browser, ip);
    const s = await person(browser, ip);
    const created = await s.page.request.post(`/api/v1/gallery/${piece.id}/comments`, { data: { body: "before" } });
    const commentId = (await created.json()).comment.id as string;

    const uid = await userId(s.user.email);
    await db`INSERT INTO suspensions (user_id, imposed_by, reason) VALUES (${uid}, ${uid}, 'test')`;

    for (const res of [
      await s.page.request.put(`/api/v1/gallery/${piece.id}/like`),
      await s.page.request.post(`/api/v1/gallery/${piece.id}/comments`, { data: { body: "after" } }),
      await s.page.request.post(`/api/v1/gallery/${piece.id}/reports`, { data: { category: "spam" } }),
    ]) {
      expect(res.status()).toBe(403);
      expect((await res.json()).error.code).toBe("account_suspended");
    }
    expect((await s.page.request.delete(`/api/v1/comments/${commentId}`)).status()).toBe(200);
    await s.ctx.close();
    await piece.ctx.close();
  });
});
