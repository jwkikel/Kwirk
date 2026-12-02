import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { emailVerificationTokens, users } from "@/db/schema";
import { SITE_NAME } from "@/lib/brand";
import { type Mail, setMailer } from "./mailer";
import { confirmPasswordReset, registerUser, requestPasswordReset, updateProfile } from "./service";
import { VERIFY_TTL_MS, confirmEmail, sendVerificationEmail } from "./verification";

const reject = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { status?: number; code?: string });

let outbox: Mail[] = [];
let mailFails = false;
const tokenFrom = (mail: Mail) => /token=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
const lastToken = () => tokenFrom(outbox.at(-1)!);

let n = 0;
async function newUser() {
  n += 1;
  const email = `v${n}@example.com`;
  const { user } = await registerUser({ email, displayName: `verify_user_${n}`, password: "correct-horse-battery" });
  outbox = []; // forget the registration mail unless a test wants it
  return user;
}
const verifiedAt = async (id: string) => (await db.select({ v: users.emailVerifiedAt }).from(users).where(eq(users.id, id)))[0]!.v;

const fake = {
  send: async (m: Mail) => {
    if (mailFails) throw new Error("smtp down");
    outbox.push(m);
  },
};

beforeAll(() => {
  setMailer(fake);
});
beforeEach(async () => {
  mailFails = false;
  outbox = [];
  await db.execute(sql`TRUNCATE users CASCADE`);
});
afterAll(async () => {
  setMailer(undefined);
  await db.execute(sql`TRUNCATE users CASCADE`);
});

describe("sending the link", () => {
  it("emails the account's address a one-time link, and stores only a hash of the token", async () => {
    const u = await newUser();
    const result = await sendVerificationEmail(u.id);
    expect(result).toEqual({ sent: true }); // no devLink: this is not a development console mailer

    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe(u.email);
    expect(outbox[0]!.text).toMatch(/\/verify-email\?token=[A-Za-z0-9_-]{43}/);
    // The email names the site, taken from the one place the name is defined.
    expect(outbox[0]!.subject).toBe(`Confirm your email for ${SITE_NAME}`);
    expect(outbox[0]!.text).toContain(SITE_NAME);
    const rows = await db.select().from(emailVerificationTokens).where(eq(emailVerificationTokens.userId, u.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).not.toContain(lastToken()); // the database never holds the usable token
    expect(rows[0]!.email).toBe(u.email);
    expect(rows[0]!.expiresAt.getTime() - Date.now()).toBeGreaterThan(VERIFY_TTL_MS - 60_000);
  });

  it("sends nothing to someone who is already verified", async () => {
    const u = await newUser();
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, u.id));
    expect(await sendVerificationEmail(u.id)).toEqual({ sent: false });
    expect(outbox).toHaveLength(0);
  });

  describe("the development shortcut (link returned because no inbox exists)", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      setMailer(fake);
    });

    it("returns the link only on a development server with no mail configured", async () => {
      const u = await newUser();
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("SMTP_URL", "");
      setMailer(undefined); // the default console mailer
      const result = await sendVerificationEmail(u.id);
      expect(result.sent).toBe(true);
      expect(result.devLink).toMatch(/\/verify-email\?token=[A-Za-z0-9_-]{43}$/);
      // It is the same link that was "emailed" (printed), and it works.
      const printed = /token=([A-Za-z0-9_-]+)/.exec(log.mock.calls.map((c) => String(c[0])).join("\n"))![1]!;
      expect(result.devLink!.endsWith(printed)).toBe(true);
      log.mockRestore();
      await confirmEmail(printed);
      expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
    });

    it("never returns it in production, or when a real or fake mailer is in use", async () => {
      const u = await newUser();
      vi.stubEnv("NODE_ENV", "development");
      expect(await sendVerificationEmail(u.id)).toEqual({ sent: true }); // fake mailer installed
      setMailer(undefined);
      vi.stubEnv("NODE_ENV", "production");
      // In production the console mailer refuses to send, and no link escapes either way.
      const err = await reject(sendVerificationEmail(u.id));
      expect(err).toMatchObject({ status: 503, code: "mail_failed" });
    });
  });

  it("registration starts unverified, and a new link replaces the old one", async () => {
    const u = await newUser();
    expect(await verifiedAt(u.id)).toBeNull();
    await sendVerificationEmail(u.id);
    const first = lastToken();
    await sendVerificationEmail(u.id);
    const second = lastToken();
    expect(second).not.toBe(first);

    expect(await reject(confirmEmail(first))).toMatchObject({ status: 400, code: "invalid_or_expired_token" });
    await confirmEmail(second);
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
  });

  it("reports a mail failure to the caller (503) rather than claiming success", async () => {
    const u = await newUser();
    mailFails = true;
    expect(await reject(sendVerificationEmail(u.id))).toMatchObject({ status: 503, code: "mail_failed" });
    expect(await verifiedAt(u.id)).toBeNull();
  });

  it("refuses deleted and unknown accounts", async () => {
    const u = await newUser();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, u.id));
    expect(await reject(sendVerificationEmail(u.id))).toMatchObject({ status: 404 });
    expect(await reject(sendVerificationEmail("00000000-0000-4000-8000-000000000001"))).toMatchObject({ status: 404 });
  });
});

describe("confirming", () => {
  it("verifies the account, which the session lookup reports", async () => {
    const u = await newUser();
    await sendVerificationEmail(u.id);
    await confirmEmail(lastToken());
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
  });

  it("works once only", async () => {
    const u = await newUser();
    await sendVerificationEmail(u.id);
    const t = lastToken();
    await confirmEmail(t);
    expect(await reject(confirmEmail(t))).toMatchObject({ status: 400, code: "invalid_or_expired_token" });
  });

  it("is single use even when requests race", async () => {
    const u = await newUser();
    await sendVerificationEmail(u.id);
    const t = lastToken();
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => confirmEmail(t)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("rejects an expired link and leaves the account unverified", async () => {
    const u = await newUser();
    await sendVerificationEmail(u.id);
    await db.update(emailVerificationTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await reject(confirmEmail(lastToken()))).toMatchObject({ status: 400 });
    expect(await verifiedAt(u.id)).toBeNull();
  });

  it("rejects made-up and malformed tokens", async () => {
    await newUser();
    for (const t of ["", "short", "x".repeat(43), "../".repeat(20), "A".repeat(500)]) {
      expect(await reject(confirmEmail(t)), t).toMatchObject({ status: 400 });
    }
  });

  it("a link for the old address stops working once the address changes", async () => {
    const u = await newUser();
    await sendVerificationEmail(u.id);
    const oldLink = lastToken();
    await updateProfile(u.id, { email: "moved@example.com", currentPassword: "correct-horse-battery" });

    expect(await reject(confirmEmail(oldLink))).toMatchObject({ status: 400 });
    expect(await verifiedAt(u.id)).toBeNull();

    await sendVerificationEmail(u.id);
    expect(outbox.at(-1)!.to).toBe("moved@example.com"); // the new address gets the new link
    await confirmEmail(lastToken());
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
  });

  it("ignores a link for an account deleted in the meantime", async () => {
    const u = await newUser();
    await sendVerificationEmail(u.id);
    const t = lastToken();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, u.id));
    expect(await reject(confirmEmail(t))).toMatchObject({ status: 400 });
  });
});

describe("other ways the address becomes verified or unverified", () => {
  it("changing the email clears verification", async () => {
    const u = await newUser();
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, u.id));
    const updated = await updateProfile(u.id, { email: "new@example.com", currentPassword: "correct-horse-battery" });
    expect(updated.emailVerified).toBe(false);
    expect(await verifiedAt(u.id)).toBeNull();
  });

  it("renaming alone, or re-saving the same email, keeps it", async () => {
    const u = await newUser();
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, u.id));
    await updateProfile(u.id, { displayName: "renamed_person" });
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
    await updateProfile(u.id, { email: u.email.toUpperCase(), currentPassword: "correct-horse-battery" });
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
  });

  it("completing a password reset proves control of the address", async () => {
    const u = await newUser();
    await requestPasswordReset(u.email);
    const token = /token=([A-Za-z0-9_-]+)/.exec(outbox.at(-1)!.text)![1]!;
    await confirmPasswordReset(token, "another-long-password");
    expect(await verifiedAt(u.id)).toBeInstanceOf(Date);
  });
});
