import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { displayNameSchema } from "@/modules/auth/validation";
import { SITE_NAME, SITE_SLUG, SITE_TAGLINE, titleFor } from "./brand";

describe("brand", () => {
  it("has a name, a tagline, and a slug that is safe in file names", () => {
    expect(SITE_NAME.trim().length).toBeGreaterThan(1);
    expect(SITE_TAGLINE.length).toBeGreaterThan(5);
    expect(SITE_SLUG).toMatch(/^[a-z0-9]+$/);
  });

  it("titleFor adds the site name the same way the layout template does", () => {
    expect(titleFor("Gallery")).toBe(`Gallery · ${SITE_NAME}`);
  });

  it("reserves the product's own name as a display name, in any letter case and punctuation", () => {
    const withSeparators = SITE_SLUG.split("").join("_"); // m_e_g_a_f_l_a_i_r
    const withHyphens = `${SITE_SLUG.slice(0, 3)}-${SITE_SLUG.slice(3)}`;
    for (const name of [SITE_SLUG, SITE_SLUG.toUpperCase(), SITE_NAME.replace(/[^A-Za-z0-9_-]/g, ""), withSeparators, withHyphens]) {
      expect(displayNameSchema.safeParse(name).success, name).toBe(false);
    }
    // ...but a name that merely contains it, or is unrelated, is fine.
    expect(displayNameSchema.safeParse(`${SITE_SLUG}_fan`).success).toBe(true);
    expect(displayNameSchema.safeParse("someone_else").success).toBe(true);
  });
});

// The name lives in src/lib/brand.ts and nowhere else. Without this guard, a new page or email that
// types the name out would be missed by the next rename, leaving two names on the site.
describe("the product name is not typed out anywhere else in the app", () => {
  const root = path.join(__dirname, "..");
  const isSource = (f: string) => /\.(ts|tsx)$/.test(f) && !/\.(test|int\.test)\.ts$/.test(f) && !f.endsWith(`lib${path.sep}brand.ts`);
  const files = (readdirSync(root, { recursive: true }) as string[]).filter(isSource);

  it("scans real source files", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("finds no literal copy of the name in them", () => {
    const offenders = files.filter((f) => readFileSync(path.join(root, f), "utf8").includes(SITE_NAME));
    expect(offenders).toEqual([]);
  });
});
