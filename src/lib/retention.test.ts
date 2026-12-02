import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BACKUP_KEEP_DAILY, BACKUP_KEEP_WEEKLY, BACKUP_RETENTION_DAYS, BACKUP_RETENTION_TEXT } from "./retention";

const root = path.join(__dirname, "..", "..");
const script = readFileSync(path.join(root, "deploy", "backup", "backup.sh"), "utf8");

describe("backup retention quoted in the policies", () => {
  it("is five weeks with 14 daily and 3 weekly snapshots", () => {
    expect(BACKUP_RETENTION_DAYS).toBe(35);
    expect(BACKUP_RETENTION_TEXT).toBe("about 5 weeks");
  });

  it("matches what the backup job really keeps, for both the database and the images", () => {
    const forgets = [...script.matchAll(/restic forget[^\n]*--keep-daily (\d+)[^\n]*--keep-weekly (\d+)/g)];
    expect(forgets.length, "one prune line each for the database and the images").toBe(2);
    for (const [, daily, weekly] of forgets) {
      expect(Number(daily)).toBe(BACKUP_KEEP_DAILY);
      expect(Number(weekly)).toBe(BACKUP_KEEP_WEEKLY);
    }
  });

  it("is what the privacy policy and the guidelines say", () => {
    for (const file of ["privacy", "guidelines"]) {
      const page = readFileSync(path.join(root, "src", "app", file, "page.tsx"), "utf8");
      expect(page, file).toContain("BACKUP_RETENTION_TEXT");
    }
  });
});
