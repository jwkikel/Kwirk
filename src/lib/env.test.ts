import { describe, expect, it } from "vitest";
import { assertProductionConfig, configProblems, configWarnings, mailFromAddress } from "./env";

const good = {
  DATABASE_URL: "postgres://u:p@db:5432/app",
  APP_URL: "https://flair.example.com",
  SMTP_URL: "smtps://user:pass@smtp.example.com:465",
  MAIL_FROM: "Example Site <no-reply@flair.example.com>",
};

describe("production configuration check", () => {
  it("accepts a complete configuration", () => {
    expect(configProblems(good)).toEqual([]);
    expect(() => assertProductionConfig(good)).not.toThrow();
  });

  it("names every missing setting at once", () => {
    const problems = configProblems({});
    for (const key of ["DATABASE_URL", "APP_URL", "SMTP_URL", "MAIL_FROM"]) {
      expect(problems.some((p) => p.startsWith(`${key}:`)), key).toBe(true);
    }
    expect(() => assertProductionConfig({})).toThrow(/DATABASE_URL[\s\S]*APP_URL/);
  });

  it("requires an https APP_URL (reset links must not travel over http)", () => {
    expect(configProblems({ ...good, APP_URL: "http://flair.example.com" }).join()).toMatch(/APP_URL/);
    expect(configProblems({ ...good, APP_URL: "not a url" }).join()).toMatch(/APP_URL/);
  });

  it("checks the mail and database URL schemes", () => {
    expect(configProblems({ ...good, SMTP_URL: "http://smtp.example.com" }).join()).toMatch(/SMTP_URL/);
    expect(configProblems({ ...good, DATABASE_URL: "mysql://x/y" }).join()).toMatch(/DATABASE_URL/);
  });

  it("requires MAIL_FROM to be a real sender address, not a placeholder that receivers would reject", () => {
    expect(mailFromAddress("Example Site <No-Reply@Flair.Example.com>")).toBe("no-reply@flair.example.com");
    expect(mailFromAddress("no-reply@flair.example.com")).toBe("no-reply@flair.example.com");
    for (const bad of ["", "Example Site", "Example Site <no-reply@localhost>", "no-reply@localhost", "a@b", "x@mail.invalid", "x@box.local", "two words@a.com", "<>"]) {
      expect(mailFromAddress(bad), bad).toBeNull();
      expect(configProblems({ ...good, MAIL_FROM: bad }).join(), bad).toMatch(/MAIL_FROM/);
    }
    expect(configProblems({ ...good, MAIL_FROM: "Flair <no-reply@flair.example.com>" })).toEqual([]);
  });

  it("requires S3 credentials only when S3 storage is chosen", () => {
    expect(configProblems({ ...good, IMAGE_STORAGE: "s3" }).join()).toMatch(/S3_BUCKET[\s\S]*S3_ACCESS_KEY[\s\S]*S3_SECRET_KEY/);
    expect(configProblems({ ...good, IMAGE_STORAGE: "s3", S3_BUCKET: "b", S3_ACCESS_KEY: "a", S3_SECRET_KEY: "s" })).toEqual([]);
    expect(configProblems({ ...good, IMAGE_STORAGE: "ftp" }).join()).toMatch(/IMAGE_STORAGE/);
  });

  it("validates the proxy hop count and Redis URL when given", () => {
    expect(configProblems({ ...good, TRUSTED_PROXY_HOPS: "two" }).join()).toMatch(/TRUSTED_PROXY_HOPS/);
    expect(configProblems({ ...good, TRUSTED_PROXY_HOPS: "0" })).toEqual([]);
    expect(configProblems({ ...good, REDIS_URL: "http://x" }).join()).toMatch(/REDIS_URL/);
    expect(configProblems({ ...good, REDIS_URL: "rediss://x:6380" })).toEqual([]);
  });

  it("warns, without failing, about settings that matter at scale", () => {
    expect(configWarnings(good).join(" ")).toMatch(/REDIS_URL[\s\S]*IMAGE_STORAGE=local[\s\S]*CRON_SECRET[\s\S]*OPENAI_API_KEY/);
    expect(configWarnings({ ...good, REDIS_URL: "redis://r", IMAGE_STORAGE: "s3", CRON_SECRET: "x", OPENAI_API_KEY: "k" })).toEqual([]);
  });
});
