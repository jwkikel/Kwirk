import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { configProblems } from "./env";

// A plain Node script (no build step), loaded by path.
const scriptPath = "../../scripts/check-deploy-env.mjs";
type Item = { level: "pass" | "warn" | "fail"; key: string; text: string };
const { parseEnv, evaluateEnv, evaluateKeys, mailFromAddress, REQUIRED, KNOWN } = (await import(/* @vite-ignore */ scriptPath)) as {
  parseEnv: (t: string) => { values: Record<string, string>; problems: string[] };
  evaluateEnv: (v: Record<string, string>) => Item[];
  evaluateKeys: (v: Record<string, string>) => Item[];
  mailFromAddress: (v: string) => string | null;
  REQUIRED: string[];
  KNOWN: Set<string>;
};

const root = path.join(__dirname, "..", "..");
const hex = (n: number, c = "a") => c.repeat(n);

const good = {
  SITE_ADDRESS: "kwirk.app",
  APP_URL: "https://kwirk.app",
  POSTGRES_PASSWORD: hex(32, "a"),
  SMTP_URL: "smtps://apikey:s3cr3tvalue@smtp.mailer-service.net:465",
  MAIL_FROM: "Kwirk <no-reply@kwirk.app>",
  CRON_SECRET: hex(32, "b"),
  CONTACT_EMAIL: "contact@kwirk.app",
  OPENAI_API_KEY: "sk-test",
  RESTIC_REPOSITORY: "s3:https://s3.us-west-004.backblazeb2.com/kwirk-backups",
  RESTIC_PASSWORD: hex(32, "c"),
  AWS_ACCESS_KEY_ID: "keyid",
  AWS_SECRET_ACCESS_KEY: "secretkey",
  MAINTENANCE_HEARTBEAT_URL: "https://hc-ping.com/aaaa",
  BACKUP_HEARTBEAT_URL: "https://hc-ping.com/bbbb",
};
const failsFor = (over: Record<string, string>, key?: string) =>
  evaluateEnv({ ...good, ...over }).filter((i) => i.level === "fail" && (key ? i.key === key : true));
const levelOf = (items: Item[], key: string) => items.find((i) => i.key === key)?.level;

describe("parseEnv", () => {
  it("reads KEY=value lines like Docker Compose does", () => {
    const { values, problems } = parseEnv(
      ['# comment', '', 'A=1', 'export B="two words"', "C='single'", 'D=plain value # trailing comment', 'E=', 'MAIL_FROM=Kwirk <no-reply@kwirk.app>'].join("\r\n"),
    );
    expect(problems).toEqual([]);
    expect(values).toEqual({ A: "1", B: "two words", C: "single", D: "plain value", E: "", MAIL_FROM: "Kwirk <no-reply@kwirk.app>" });
  });

  it("reports malformed lines and repeated settings", () => {
    const { problems } = parseEnv("A=1\nthis is not valid\nA=2");
    expect(problems.join("|")).toMatch(/line 2: not in KEY=value form/);
    expect(problems.join("|")).toMatch(/A is set more than once/);
  });
});

describe("evaluateEnv", () => {
  it("passes a complete, sensible configuration with nothing failing", () => {
    expect(evaluateEnv(good).filter((i) => i.level === "fail")).toEqual([]);
  });

  it("fails on every missing required setting, naming each", () => {
    const empty = evaluateEnv({}).filter((i) => i.level === "fail").map((i) => i.key);
    for (const key of REQUIRED) expect(empty, key).toContain(key);
  });

  it("checks the site address and URL agree and are real", () => {
    expect(failsFor({ SITE_ADDRESS: "https://kwirk.app" }, "SITE_ADDRESS")).toHaveLength(1);
    expect(failsFor({ SITE_ADDRESS: "localhost" }, "SITE_ADDRESS")).toHaveLength(1);
    expect(failsFor({ SITE_ADDRESS: "megaflair.example.com", APP_URL: "https://megaflair.example.com" }, "SITE_ADDRESS")).toHaveLength(1);
    expect(failsFor({ APP_URL: "http://kwirk.app" }, "APP_URL")).toHaveLength(1);
    expect(failsFor({ APP_URL: "https://other.app" }, "APP_URL")[0]?.text).toMatch(/same domain/);
    expect(levelOf(evaluateEnv({ ...good, APP_URL: "https://kwirk.app/app" }), "APP_URL")).toBe("warn");
  });

  it("requires a letters-and-digits database password of reasonable length", () => {
    expect(failsFor({ POSTGRES_PASSWORD: "has/special@chars!!!!!!!!" }, "POSTGRES_PASSWORD")[0]?.text).toMatch(/letters and digits/);
    expect(failsFor({ POSTGRES_PASSWORD: "short" }, "POSTGRES_PASSWORD")).toHaveLength(1);
    expect(levelOf(evaluateEnv({ ...good, POSTGRES_PASSWORD: hex(15) }), "POSTGRES_PASSWORD")).toBe("warn");
  });

  it("requires long secrets, and warns when one value is reused for two purposes", () => {
    expect(failsFor({ CRON_SECRET: "x".repeat(23) }, "CRON_SECRET")).toHaveLength(1);
    expect(failsFor({ RESTIC_PASSWORD: "x".repeat(15) }, "RESTIC_PASSWORD")).toHaveLength(1);
    const reused = evaluateEnv({ ...good, CRON_SECRET: good.POSTGRES_PASSWORD });
    expect(reused.some((i) => i.level === "warn" && /same value/.test(i.text))).toBe(true);
  });

  it("rejects template placeholders for email and backups", () => {
    expect(failsFor({ SMTP_URL: "smtps://username:password@smtp.provider.example:465" }, "SMTP_URL")[0]?.text).toMatch(/placeholder/);
    expect(failsFor({ RESTIC_REPOSITORY: "s3:https://s3.us-west-004.backblazeb2.com/your-backup-bucket" }, "RESTIC_REPOSITORY")[0]?.text).toMatch(/placeholder/);
  });

  it("catches an unescaped special character in the SMTP password", () => {
    expect(failsFor({ SMTP_URL: "smtps://user:p@ss@smtp.mailer-service.net:465" }, "SMTP_URL")[0]?.text).toMatch(/Percent-encode/);
    expect(failsFor({ SMTP_URL: "smtps://user:p%40ss@smtp.mailer-service.net:465" }, "SMTP_URL")).toHaveLength(0);
    expect(failsFor({ SMTP_URL: "https://smtp.mailer-service.net" }, "SMTP_URL")).toHaveLength(1);
  });

  it("needs a real sender address, and warns about one on a different domain", () => {
    for (const bad of ["Kwirk", "Kwirk <no-reply@localhost>", "no-reply@x.invalid"]) expect(failsFor({ MAIL_FROM: bad }, "MAIL_FROM"), bad).toHaveLength(1);
    expect(levelOf(evaluateEnv({ ...good, MAIL_FROM: "Kwirk <no-reply@mail.kwirk.app>" }), "MAIL_FROM")).toBe("pass"); // a subdomain is fine
    expect(levelOf(evaluateEnv({ ...good, MAIL_FROM: "Kwirk <hello@somewhere-else.com>" }), "MAIL_FROM")).toBe("warn");
  });

  it("treats the contact address as optional but validated", () => {
    expect(levelOf(evaluateEnv({ ...good, CONTACT_EMAIL: "" }), "CONTACT_EMAIL")).toBe("warn");
    expect(failsFor({ CONTACT_EMAIL: "not an email" }, "CONTACT_EMAIL")).toHaveLength(1);
  });

  it("accepts only backup repositories the stack can actually reach", () => {
    expect(failsFor({ RESTIC_REPOSITORY: "/restic-local" }, "RESTIC_REPOSITORY")[0]?.text).toMatch(/local path/);
    expect(failsFor({ RESTIC_REPOSITORY: "sftp:me@host:/backups" }, "RESTIC_REPOSITORY")[0]?.text).toMatch(/S3-compatible/);
    expect(failsFor({ RESTIC_REPOSITORY: "b2:bucket:path" }, "RESTIC_REPOSITORY")).toHaveLength(1);
    expect(failsFor({ AWS_ACCESS_KEY_ID: "" }, "AWS_ACCESS_KEY_ID")).toHaveLength(1); // an s3: repository needs its keys
    expect(failsFor({ RESTIC_REPOSITORY: "rest:https://backups.mybackups.io/repo" }, "RESTIC_REPOSITORY")).toHaveLength(0);
  });

  it("requires https heartbeat URLs when set, and nudges when they are not", () => {
    expect(failsFor({ BACKUP_HEARTBEAT_URL: "http://hc.test/x" }, "BACKUP_HEARTBEAT_URL")).toHaveLength(1);
    expect(levelOf(evaluateEnv({ ...good, BACKUP_HEARTBEAT_URL: "" }), "BACKUP_HEARTBEAT_URL")).toBe("warn");
  });

  it("warns about non-standard ports and an unset screening key, which are not failures", () => {
    const items = evaluateEnv({ ...good, HTTPS_PORT: "8443", OPENAI_API_KEY: "" });
    expect(levelOf(items, "HTTPS_PORT")).toBe("warn");
    expect(levelOf(items, "OPENAI_API_KEY")).toBe("warn");
    expect(items.filter((i) => i.level === "fail")).toEqual([]);
  });
});

describe("evaluateKeys", () => {
  it("flags settings this stack does not use, which are usually typos", () => {
    expect(evaluateKeys({ ...good, SMPT_URL: "x" }).map((i) => i.key)).toEqual(["SMPT_URL"]);
    expect(evaluateKeys(good)).toEqual([]);
  });
});

describe("the template and the Compose file stay in step with the preflight", () => {
  const template = parseEnv(readFileSync(path.join(root, "deploy", ".env.example"), "utf8"));

  it("the unfilled template is not ready to deploy (placeholders are caught)", () => {
    expect(template.problems).toEqual([]);
    const fails = evaluateEnv(template.values).filter((i) => i.level === "fail");
    expect(fails.length).toBeGreaterThan(3);
  });

  it("every setting in the template is one the preflight knows about", () => {
    expect(evaluateKeys(template.values)).toEqual([]);
  });

  it("requires everything the Compose file marks as required (except the image tag ship.ps1 sets)", () => {
    const compose = readFileSync(path.join(root, "deploy", "docker-compose.yml"), "utf8");
    const required = new Set([...compose.matchAll(/\$\{([A-Z_]+):\?/g)].map((m) => m[1]!));
    required.delete("IMAGE_TAG");
    expect(required.size).toBeGreaterThan(5);
    for (const key of required) expect(REQUIRED, key).toContain(key);
    for (const key of REQUIRED) expect(KNOWN.has(key), key).toBe(true);
  });
});

describe("the preflight never accepts what the app's own startup check rejects", () => {
  const app = (over: Record<string, string>) =>
    configProblems({ DATABASE_URL: "postgres://u:p@db:5432/app", APP_URL: good.APP_URL, SMTP_URL: good.SMTP_URL, MAIL_FROM: good.MAIL_FROM, ...over });

  it("agrees on MAIL_FROM", () => {
    for (const v of ["Kwirk <no-reply@kwirk.app>", "no-reply@kwirk.app", "Kwirk", "Kwirk <no-reply@localhost>", "x@mail.invalid", "x@box.local", "a@b", "<>", "two words@a.com"]) {
      const appAccepts = app({ MAIL_FROM: v }).every((p) => !p.startsWith("MAIL_FROM"));
      const scriptAccepts = failsFor({ MAIL_FROM: v }, "MAIL_FROM").length === 0;
      if (scriptAccepts) expect(appAccepts, v).toBe(true);
      expect(mailFromAddress(v) !== null, v).toBe(appAccepts);
    }
  });

  it("agrees on APP_URL and SMTP_URL", () => {
    for (const v of ["https://kwirk.app", "http://kwirk.app", "kwirk.app", "ftp://kwirk.app"]) {
      const appAccepts = app({ APP_URL: v }).every((p) => !p.startsWith("APP_URL"));
      if (failsFor({ APP_URL: v }, "APP_URL").length === 0) expect(appAccepts, v).toBe(true);
    }
    for (const v of ["smtps://u:p@smtp.mailer-service.net:465", "smtp://u:p@smtp.mailer-service.net", "http://smtp.mailer-service.net", "nonsense"]) {
      const appAccepts = app({ SMTP_URL: v }).every((p) => !p.startsWith("SMTP_URL"));
      if (failsFor({ SMTP_URL: v }, "SMTP_URL").length === 0) expect(appAccepts, v).toBe(true);
    }
  });
});
