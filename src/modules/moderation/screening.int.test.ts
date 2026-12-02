import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { submissions, users } from "@/db/schema";
import { emptyDocument } from "@/editor/document";
import { createSubmission } from "@/modules/gallery/submissions";
import { setAdvisoryScanner } from "@/modules/images/scan";
import { saveImage } from "@/modules/images/service";
import { createProject } from "@/modules/projects/service";
import { getReviewDetail, listQueue } from "./service";

const png = (r: number) => sharp({ create: { width: 200, height: 120, channels: 3, background: { r, g: 20, b: 20 } } }).png().toBuffer();
let authorId = "";
let modId = "";
let n = 0;

async function submit(title: string) {
  n += 1;
  const image = await saveImage(authorId, await png(30 + n));
  const project = await createProject(authorId, { sourceImageId: image.id, document: emptyDocument(200, 120) });
  return createSubmission(authorId, project.id, { title, description: "", tags: [] }, await png(60 + n));
}
const flagsOf = async (id: string) => (await db.select({ f: submissions.scanFlags }).from(submissions).where(eq(submissions.id, id)))[0]!.f;

beforeAll(async () => {
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
  const [a, m] = await db
    .insert(users)
    .values([
      { email: "scr-a@example.com", displayName: "scr_author", passwordHash: "x" },
      { email: "scr-m@example.com", displayName: "scr_mod", passwordHash: "x", role: "moderator" },
    ])
    .returning({ id: users.id });
  authorId = a!.id;
  modId = m!.id;
});
afterEach(() => {
  setAdvisoryScanner(undefined);
  vi.unstubAllEnvs();
});
afterAll(async () => {
  setAdvisoryScanner(undefined);
  await db.execute(sql`TRUNCATE users, stored_images, tags CASCADE`);
});

describe("advisory screening of submissions", () => {
  it("stores what the scanner flags, shows it to moderators, and doesn't block", async () => {
    setAdvisoryScanner({ flags: async () => ["violence"] });
    const s = await submit("flagged one");
    expect(s.status).toBe("pending");
    expect(await flagsOf(s.id)).toEqual(["violence"]);
    expect((await getReviewDetail(modId, s.id)).scanFlags).toEqual(["violence"]);
  });

  it("records a clean result as an empty list, distinct from 'not screened'", async () => {
    setAdvisoryScanner({ flags: async () => [] });
    const clean = await submit("clean one");
    expect(await flagsOf(clean.id)).toEqual([]);

    setAdvisoryScanner(null);
    const unscreened = await submit("unscreened one");
    expect(await flagsOf(unscreened.id)).toBeNull();
    expect((await getReviewDetail(modId, unscreened.id)).scanFlags).toEqual([]);
  });

  it("fails open: a broken scanner still lets the submission through, unflagged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setAdvisoryScanner({
      flags: async () => {
        throw new Error("openai down");
      },
    });
    const s = await submit("scanner down");
    expect(s.status).toBe("pending");
    expect(await flagsOf(s.id)).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("puts flagged work first in the pending queue, then oldest first", async () => {
    await db.execute(sql`TRUNCATE submissions CASCADE`);
    setAdvisoryScanner({ flags: async () => [] });
    const older = await submit("older clean");
    const newer = await submit("newer clean");
    setAdvisoryScanner({ flags: async () => ["sexual"] });
    const flagged = await submit("newest flagged");

    const { items } = await listQueue(modId, { status: "pending" });
    expect(items.map((i) => i.id)).toEqual([flagged.id, older.id, newer.id]);
    expect(items[0]!.scanFlags).toEqual(["sexual"]);
  });
});
