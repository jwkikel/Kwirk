import type { Browser } from "@playwright/test";
import { approve, cleanup, db, expect, insertTestAsset, newUser, setRole, signUp, startEditing, submitViaApi, test, userId } from "./helpers";

test.afterEach(async () => {
  await cleanup();
});

const ctxFor = (browser: Browser, ip: string) => browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });

async function person(browser: Browser, ip: string, role?: "moderator" | "admin") {
  const ctx = await ctxFor(browser, ip);
  const page = await ctx.newPage();
  const user = newUser();
  await signUp(page, user);
  if (role) await setRole(user.email, role);
  return { ctx, page, user };
}

test.describe("who may administer", () => {
  test("guests are sent to sign in; users and moderators get a 403 on every admin page and API", async ({ page, browser, ip }) => {
    await page.goto("/admin/users");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fadmin%2Fusers/);

    const anon = await ctxFor(browser, ip);
    for (const path of ["/api/v1/admin/users", "/api/v1/admin/audit", "/api/v1/admin/assets"]) {
      expect((await anon.request.get(path)).status(), path).toBe(401);
    }

    const target = await person(browser, ip);
    const targetId = await userId(target.user.email);
    for (const who of [await person(browser, ip), await person(browser, ip, "moderator")]) {
      for (const path of ["/admin", "/admin/users", `/admin/users/${targetId}`, "/admin/audit", "/admin/assets"]) {
        expect((await who.page.goto(path))?.status(), path).toBe(403);
      }
      expect((await who.page.request.get("/api/v1/admin/users")).status()).toBe(403);
      expect((await who.page.request.get(`/api/v1/admin/users/${targetId}`)).status()).toBe(403);
      expect((await who.page.request.get("/api/v1/admin/audit")).status()).toBe(403);
      expect((await who.page.request.get("/api/v1/admin/assets")).status()).toBe(403);
      expect((await who.page.request.put(`/api/v1/admin/users/${targetId}/role`, { data: { role: "admin" } })).status()).toBe(403);
      expect((await who.page.request.post(`/api/v1/admin/users/${targetId}/suspensions`, { data: { reason: "x" } })).status()).toBe(403);
      await who.ctx.close();
    }
    expect((await db`SELECT role FROM users WHERE id = ${targetId}`)[0]!.role).toBe("user");
    await anon.close();
    await target.ctx.close();
  });

  test("admin changes are same-origin only", async ({ browser, ip }) => {
    const admin = await person(browser, ip, "admin");
    const target = await person(browser, ip);
    const id = await userId(target.user.email);
    const res = await admin.page.request.put(`/api/v1/admin/users/${id}/role`, { data: { role: "moderator" }, headers: { origin: "https://evil.example" } });
    expect(res.status()).toBe(403);
    expect((await db`SELECT role FROM users WHERE id = ${id}`)[0]!.role).toBe("user");
    await admin.ctx.close();
    await target.ctx.close();
  });
});

test.describe("users and roles", () => {
  test("find a user, promote them, and the new role works immediately and is audited", async ({ browser, ip }) => {
    const admin = await person(browser, ip, "admin");
    const target = await person(browser, ip);
    await target.page.goto("/mod");
    expect((await target.page.goto("/mod"))?.status()).toBe(403);

    await admin.page.goto("/admin/users");
    await admin.page.getByLabel("Search").fill(target.user.displayName.toUpperCase()); // case-insensitive
    await admin.page.getByRole("button", { name: "Search" }).click();
    const row = admin.page.getByTestId("user-row");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(target.user.email);
    await row.getByRole("link", { name: target.user.displayName }).click();

    await expect(admin.page.getByTestId("user-role")).toHaveText("user");
    await expect(admin.page.getByTestId("user-activity")).toContainText("0 projects");
    await admin.page.getByLabel("New role").selectOption("moderator");
    await admin.page.getByLabel("Reason (optional)").fill("Helping out");
    await admin.page.getByRole("button", { name: "Change role" }).click();
    await expect(admin.page.getByTestId("user-role")).toHaveText("moderator");

    // No re-login needed: the same session now has the new role.
    expect((await target.page.goto("/mod"))?.status()).toBe(200);
    await expect(target.page.getByRole("heading", { name: "Moderation" })).toBeVisible();

    await admin.page.goto("/admin/audit");
    const entry = admin.page.getByTestId("audit-row").filter({ hasText: "role_change" }).filter({ hasText: target.user.displayName });
    await expect(entry).toContainText("Helping out");
    await expect(entry).toContainText(admin.user.displayName);
    await expect(entry).toContainText('"from":"user"'); // (jsonb does not preserve key order)
    await expect(entry).toContainText('"to":"moderator"');
    await admin.ctx.close();
    await target.ctx.close();
  });

  test("you can't change your own role, in the page or the API", async ({ browser, ip }) => {
    const admin = await person(browser, ip, "admin");
    const myId = await userId(admin.user.email);
    await admin.page.goto(`/admin/users/${myId}`);
    await expect(admin.page.getByText("You can't change your own role")).toBeVisible();
    await expect(admin.page.getByRole("button", { name: "Change role" })).toHaveCount(0);
    const res = await admin.page.request.put(`/api/v1/admin/users/${myId}/role`, { data: { role: "user" } });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe("self_change");
    expect((await db`SELECT role FROM users WHERE id = ${myId}`)[0]!.role).toBe("admin");
    await admin.ctx.close();
  });

  test("the API validates input and reports problems per field", async ({ browser, ip }) => {
    const admin = await person(browser, ip, "admin");
    const target = await person(browser, ip);
    const id = await userId(target.user.email);

    const badRole = await admin.page.request.put(`/api/v1/admin/users/${id}/role`, { data: { role: "owner" } });
    expect(badRole.status()).toBe(422);
    expect((await badRole.json()).error.fields.role).toBeTruthy();
    expect((await admin.page.request.put(`/api/v1/admin/users/not-a-uuid/role`, { data: { role: "user" } })).status()).toBe(404);
    expect((await admin.page.request.put(`/api/v1/admin/users/00000000-0000-4000-8000-000000000000/role`, { data: { role: "user" } })).status()).toBe(404);
    expect((await admin.page.request.get("/api/v1/admin/users?limit=0")).status()).toBe(422);
    expect((await admin.page.request.get("/api/v1/admin/audit?actor=nope")).status()).toBe(422);

    // The listing is searchable, and a wildcard search finds literal characters only.
    const list = await admin.page.request.get(`/api/v1/admin/users?q=${encodeURIComponent("%")}`);
    expect(((await list.json()) as { total: number }).total).toBe(0);
    const found = await admin.page.request.get(`/api/v1/admin/users?q=${encodeURIComponent(target.user.email)}`);
    expect(((await found.json()) as { items: { id: string }[] }).items.map((u) => u.id)).toEqual([id]);
    await admin.ctx.close();
    await target.ctx.close();
  });
});

test.describe("suspensions", () => {
  test("suspend takes effect at once; lifting restores access; both are audited", async ({ browser, ip }) => {
    const admin = await person(browser, ip, "admin");
    const author = await person(browser, ip);
    const subject = await person(browser, ip);
    const piece = await submitViaApi(author.page, "Likeable");
    await approve(piece);
    const like = () => subject.page.request.put(`/api/v1/gallery/${piece}/like`);
    expect((await like()).status()).toBe(200);

    await admin.page.goto(`/admin/users/${await userId(subject.user.email)}`);
    const suspend = admin.page.getByRole("button", { name: "Suspend", exact: true });
    await expect(suspend).toBeDisabled(); // a reason is required
    await admin.page.getByLabel("Reason", { exact: true }).fill("Posting spam");
    await admin.page.getByLabel("Length").selectOption("7");
    await suspend.click();
    await expect(admin.page.getByTestId("user-status")).toHaveText("suspended");
    await expect(admin.page.getByTestId("suspensions")).toContainText("Posting spam");

    // Writes are blocked at once, reads still work.
    const blocked = await subject.page.request.delete(`/api/v1/gallery/${piece}/like`);
    expect(blocked.status()).toBe(403);
    expect((await blocked.json()).error.code).toBe("account_suspended");
    expect((await subject.page.request.get(`/api/v1/gallery/${piece}`)).status()).toBe(200);

    await admin.page.getByRole("button", { name: "Lift suspension" }).click();
    await expect(admin.page.getByTestId("user-status")).toHaveText("active");
    expect((await subject.page.request.delete(`/api/v1/gallery/${piece}/like`)).status()).toBe(200);

    await admin.page.goto(`/admin/audit?target=${await userId(subject.user.email)}`);
    await expect(admin.page.getByTestId("audit-row").filter({ hasText: "suspend" }).first()).toBeVisible();
    await expect(admin.page.getByTestId("audit-row").filter({ hasText: "lift_suspension" })).toHaveCount(1);
    await expect(admin.page.getByTestId("audit-total")).toHaveText("2 entries");
    for (const c of [admin.ctx, author.ctx, subject.ctx]) await c.close();
  });

  test("the API refuses self-suspension, double suspension, past dates and over-long terms", async ({ browser, ip }) => {
    const admin = await person(browser, ip, "admin");
    const target = await person(browser, ip);
    const tid = await userId(target.user.email);
    const url = `/api/v1/admin/users/${tid}/suspensions`;

    const self = await admin.page.request.post(`/api/v1/admin/users/${await userId(admin.user.email)}/suspensions`, { data: { reason: "x" } });
    expect(self.status()).toBe(403);
    expect((await admin.page.request.post(url, { data: { reason: " " } })).status()).toBe(422);
    expect((await admin.page.request.post(url, { data: { reason: "x", endsAt: new Date(Date.now() - 1000).toISOString() } })).status()).toBe(422);
    expect((await admin.page.request.post(url, { data: { reason: "x", endsAt: "tomorrow" } })).status()).toBe(422);
    expect((await admin.page.request.post(url, { data: { reason: "x", endsAt: new Date(Date.now() + 7 * 365 * 86400_000).toISOString() } })).status()).toBe(422);
    expect((await db`SELECT 1 FROM suspensions WHERE user_id = ${tid}`)).toHaveLength(0);

    const ok = await admin.page.request.post(url, { data: { reason: "first", endsAt: new Date(Date.now() + 3600_000).toISOString() } });
    expect(ok.status()).toBe(201);
    const again = await admin.page.request.post(url, { data: { reason: "second" } });
    expect(again.status()).toBe(409);
    expect((await again.json()).error.code).toBe("already_suspended");
    expect((await db`SELECT 1 FROM suspensions WHERE user_id = ${tid}`)).toHaveLength(1);

    const sid = ((await ok.json()) as { user: { suspensions: { id: string }[] } }).user.suspensions[0]!.id;
    expect((await admin.page.request.delete(`${url}/${sid}`)).status()).toBe(200);
    expect((await admin.page.request.delete(`${url}/${sid}`)).status()).toBe(409);
    await admin.ctx.close();
    await target.ctx.close();
  });
});

test.describe("audit log", () => {
  test("moderators see their decisions in /mod/log but never role changes or suspensions", async ({ browser, ip }) => {
    const admin = await person(browser, ip, "admin");
    const mod = await person(browser, ip, "moderator");
    const author = await person(browser, ip);
    const modId = await userId(mod.user.email);

    await admin.page.request.post(`/api/v1/admin/users/${await userId(author.user.email)}/suspensions`, { data: { reason: "hidden-admin-reason" } });
    await admin.page.request.put(`/api/v1/admin/users/${modId}/role`, { data: { role: "moderator", reason: "also-hidden" } }); // no-op
    const piece = await submitViaApi(admin.page, "Reviewed by mod");
    expect((await mod.page.request.post(`/api/v1/mod/submissions/${piece}/reject`, { data: { reason: "visible-mod-reason" } })).status()).toBe(200);

    await mod.page.goto("/mod/log");
    await expect(mod.page.getByTestId("log-row").filter({ hasText: "visible-mod-reason" })).toBeVisible();
    const html = await mod.page.content();
    expect(html).not.toContain("hidden-admin-reason");
    expect(html).not.toContain("suspend");
    const api = JSON.stringify(await (await mod.page.request.get("/api/v1/mod/log?limit=100")).json());
    expect(api).not.toContain("hidden-admin-reason");

    // The admin sees both in the audit log, and can filter by action.
    await admin.page.goto("/admin/audit?action=suspend");
    await expect(admin.page.getByTestId("audit-row").filter({ hasText: "hidden-admin-reason" })).toBeVisible();
    await admin.page.goto("/admin/audit?action=reject");
    await expect(admin.page.getByTestId("audit-row").filter({ hasText: "visible-mod-reason" })).toBeVisible();
    for (const c of [admin.ctx, mod.ctx, author.ctx]) await c.close();
  });
});

test.describe("asset catalogue", () => {
  test("the public list is open and lightly cached, and has no internal fields", async ({ browser, ip }) => {
    const anon = await ctxFor(browser, ip);
    const res = await anon.request.get("/api/v1/assets");
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toContain("max-age=60");
    const { items } = (await res.json()) as { items: Record<string, unknown>[] };
    expect(items.length).toBeGreaterThanOrEqual(19);
    expect(Object.keys(items[0]!).sort()).toEqual(["category", "id", "kind", "name"]);
    expect((await anon.request.get("/api/v1/assets?kind=nonsense")).status()).toBe(422);
    const stamps = (await (await anon.request.get("/api/v1/assets?kind=stamp")).json()) as { items: { kind: string }[] };
    expect(stamps.items.every((i) => i.kind === "stamp")).toBe(true);
    await anon.close();
  });

  test("an admin renames, retires and restores an asset; the public list follows; changes are audited", async ({ browser, ip }) => {
    const admin = await person(browser, ip, "admin");
    const asset = await insertTestAsset("effect");
    const pub = await ctxFor(browser, ip);
    const listed = async () => ((await (await pub.request.get("/api/v1/assets?kind=effect")).json()) as { items: { id: string }[] }).items.map((i) => i.id);
    expect(await listed()).toContain(asset.id);

    await admin.page.goto("/admin/assets");
    const row = admin.page.getByTestId("asset-row").filter({ has: admin.page.getByLabel(`Name of ${asset.name}`) });
    await expect(row).toHaveAttribute("data-active", "true");
    await row.getByLabel(`Name of ${asset.name}`).fill(`${asset.name}-renamed`);
    await row.getByRole("button", { name: "Save" }).click();
    await expect(admin.page.getByLabel(`Name of ${asset.name}-renamed`)).toBeVisible();

    const renamed = admin.page.getByTestId("asset-row").filter({ has: admin.page.getByLabel(`Name of ${asset.name}-renamed`) });
    await renamed.getByRole("button", { name: "Retire" }).click();
    await expect(renamed).toHaveAttribute("data-active", "false");
    expect(await listed()).not.toContain(asset.id);

    await renamed.getByRole("button", { name: "Restore" }).click();
    await expect(renamed).toHaveAttribute("data-active", "true");
    expect(await listed()).toContain(asset.id);

    await admin.page.goto(`/admin/audit?target=${asset.id}`);
    await expect(admin.page.getByTestId("audit-row")).toHaveCount(3); // rename, retire, restore
    await expect(admin.page.getByTestId("audit-row").first()).toContainText("asset_update");

    // A duplicate name within a kind is refused with a message.
    const other = await insertTestAsset("effect");
    await admin.page.goto("/admin/assets");
    const otherRow = admin.page.getByTestId("asset-row").filter({ has: admin.page.getByLabel(`Name of ${other.name}`) });
    await otherRow.getByLabel(`Name of ${other.name}`).fill(`${asset.name}-RENAMED`);
    await otherRow.getByRole("button", { name: "Save" }).click();
    await expect(otherRow.getByTestId("form-error")).toContainText("already has that name");
    await pub.close();
    await admin.ctx.close();
  });

  test("the admin asset API validates input, is admin-only, and never deletes", async ({ browser, ip }) => {
    const admin = await person(browser, ip, "admin");
    const user = await person(browser, ip);
    const asset = await insertTestAsset();
    const url = `/api/v1/admin/assets/${asset.id}`;

    expect((await user.page.request.patch(url, { data: { active: false } })).status()).toBe(403);
    expect((await admin.page.request.patch(url, { data: {} })).status()).toBe(422);
    expect((await admin.page.request.patch(url, { data: { name: "" } })).status()).toBe(422);
    expect((await admin.page.request.patch(url, { data: { name: "x".repeat(41) } })).status()).toBe(422);
    expect((await admin.page.request.patch(url, { data: { active: "no" } })).status()).toBe(422);
    expect((await admin.page.request.patch(`/api/v1/admin/assets/00000000-0000-4000-8000-000000000000`, { data: { active: false } })).status()).toBe(404);
    expect((await admin.page.request.delete(url)).status()).toBe(405); // there is no delete
    expect((await db`SELECT active FROM assets WHERE id = ${asset.id}`)[0]!.active).toBe(true);
    await admin.ctx.close();
    await user.ctx.close();
  });

  test("the editor offers only active stamps and still works when the list can't load", async ({ page }) => {
    await page.route("**/api/v1/assets", async (route) => {
      const real = await route.fetch();
      const body = (await real.json()) as { items: { id: string; name: string }[] };
      await route.fulfill({ response: real, json: { items: body.items.filter((i) => i.name !== "Star") } });
    });
    await startEditing(page);
    await expect(page.getByRole("button", { name: "Add Heart stamp" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add Star stamp" })).toHaveCount(0);
    await expect(page.getByLabel("Sepia")).toBeVisible();

    await page.unrouteAll();
    await page.route("**/api/v1/assets", (route) => route.abort());
    await startEditing(page);
    await expect(page.getByRole("button", { name: "Add Star stamp" })).toBeVisible(); // fail open
  });
});
