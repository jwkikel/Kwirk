import { describe, expect, it } from "vitest";

// A plain Node script (no build step), loaded by path.
const path = "../../scripts/verify-restore.mjs";
type Item = { level: "pass" | "warn" | "fail"; text: string };
type Snapshot = {
  journalCount: number;
  appliedCount: number;
  counts: Record<string, number | null>;
  admins: number;
  approvedWithoutPublishDate: number;
  newestRecord: Date | null;
  now: Date;
  maxAgeHours?: number;
};
const { evaluate, evaluateFiles } = (await import(/* @vite-ignore */ path)) as {
  evaluate: (s: Snapshot) => Item[];
  evaluateFiles: (r: { checked: number; missing: string[] }) => Item[];
};

const now = new Date("2026-12-02T12:00:00Z");
const healthy = (over: Partial<Snapshot> = {}): Snapshot => ({
  journalCount: 8,
  appliedCount: 8,
  counts: { users: 12, projects: 30, submissions: 9, stored_images: 70 },
  admins: 1,
  approvedWithoutPublishDate: 0,
  newestRecord: new Date("2026-12-02T09:00:00Z"),
  now,
  ...over,
});
const worst = (items: Item[]) => (items.some((i) => i.level === "fail") ? "fail" : items.some((i) => i.level === "warn") ? "warn" : "pass");
const text = (items: Item[]) => items.map((i) => i.text).join(" | ");

describe("evaluate (restored database)", () => {
  it("passes a complete, recent restore", () => {
    expect(worst(evaluate(healthy()))).toBe("pass");
  });

  it("fails when migrations are missing (an older backup, or a restore that stopped early)", () => {
    const r = evaluate(healthy({ appliedCount: 5 }));
    expect(worst(r)).toBe("fail");
    expect(text(r)).toMatch(/Only 5 of 8 migrations/);
  });

  it("fails when the backup is from newer code than the one checking it", () => {
    expect(text(evaluate(healthy({ appliedCount: 10 })))).toMatch(/newer version/);
  });

  it("fails and names the tables that are missing", () => {
    const r = evaluate(healthy({ counts: { users: 3, projects: null, comments: null } }));
    expect(worst(r)).toBe("fail");
    expect(text(r)).toMatch(/Missing tables: projects, comments/);
  });

  it("fails on an empty users table, warns when there is no admin", () => {
    expect(worst(evaluate(healthy({ counts: { users: 0 }, admins: 0 })))).toBe("fail");
    expect(worst(evaluate(healthy({ admins: 0 })))).toBe("warn");
  });

  it("fails on inconsistent data", () => {
    expect(text(evaluate(healthy({ approvedWithoutPublishDate: 2 })))).toMatch(/2 approved submission/);
    expect(worst(evaluate(healthy({ approvedWithoutPublishDate: 2 })))).toBe("fail");
  });

  it("judges the backup's age only when a limit is given", () => {
    const old = new Date("2026-11-20T00:00:00Z");
    expect(worst(evaluate(healthy({ newestRecord: old })))).toBe("pass"); // reported, not judged
    expect(text(evaluate(healthy({ newestRecord: old })))).toMatch(/12\.\d days old/);
    const r = evaluate(healthy({ newestRecord: old, maxAgeHours: 36 }));
    expect(worst(r)).toBe("fail");
    expect(text(r)).toMatch(/stale/);
    expect(worst(evaluate(healthy({ maxAgeHours: 36 })))).toBe("pass"); // 3 hours old
  });

  it("warns, rather than failing, when nothing has a date", () => {
    expect(worst(evaluate(healthy({ newestRecord: null })))).toBe("warn");
  });
});

describe("evaluateFiles", () => {
  it("passes when every sampled file exists, fails and names missing ones, warns on nothing to check", () => {
    expect(worst(evaluateFiles({ checked: 25, missing: [] }))).toBe("pass");
    const r = evaluateFiles({ checked: 25, missing: ["a.png", "b.webp", "c.jpg", "d.png"] });
    expect(worst(r)).toBe("fail");
    expect(text(r)).toMatch(/4 of 25.*a\.png, b\.webp, c\.jpg/);
    expect(worst(evaluateFiles({ checked: 0, missing: [] }))).toBe("warn");
  });
});
