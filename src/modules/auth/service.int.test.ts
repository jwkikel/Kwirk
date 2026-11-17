import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { passwordResetTokens, sessions, suspensions, users } from "@/db/schema";
import { type Mail, setMailer } from "./mailer";
import {
  changePassword,
  confirmPasswordReset,
  deleteAccount,
  loginUser,
  registerUser,
  requestPasswordReset,
  updateProfile,
} from "./service";
import { SESSION_TTL_MS, createSession, findSession, revokeSessionByToken } from "./sessions";
import { hashToken } from "./tokens";

const PW = "correct-horse-battery";

let sent: Mail[] = [];
setMailer({ send: async (m) => void sent.push(m) });

beforeAll(async () => {
  await db.execute(sql`TRUNCATE users CASCADE`); // dedicated test database
});
beforeEach(() => {
  sent = [];
});
afterAll(async () => {
  await db.execute(sql`TRUNCATE users CASCADE`);
});

let n = 0;
const fresh = (over: Partial<{ email: string; displayName: string; password: string }> = {}) => {
  n += 1;
  return { email: `user${n}@example.com`, displayName: `user_${n}`, password: PW, ...over };
};
const reject = async (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { code?: string; status?: number });

describe("registration", () => {
  it("creates a user with a hashed password and a working session", async () => {
    const { user, session } = await registerUser(fresh({ email: "New@Example.com" }));
    expect(user.email).toBe("new@example.com");
    expect(user.role).toBe("user");

    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row?.passwordHash).not.toContain(PW);

    const found = await findSession(session.token);
    expect(found?.user.id).toBe(user.id);
    expect(found?.suspended).toBe(false);
  });

  it("stores only a hash of the session token", async () => {
    const { user, session } = await registerUser(fresh());
    const rows = await db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(hashToken(session.token));
    expect(rows[0]?.id).not.toBe(session.token);
  });

  it("rejects duplicate emails regardless of case", async () => {
    const a = fresh();
    await registerUser(a);
    const err = await reject(registerUser(fresh({ email: a.email.toUpperCase() })));
    expect(err).toMatchObject({ status: 409, code: "email_taken" });
  });

  it("rejects duplicate display names regardless of case", async () => {
    const a = fresh();
    await registerUser(a);
    const err = await reject(registerUser(fresh({ displayName: a.displayName.toUpperCase() })));
    expect(err).toMatchObject({ status: 409, code: "display_name_taken" });
  });
});

describe("login", () => {
  it("signs in with the right password, case-insensitively on email", async () => {
    const a = fresh();
    await registerUser(a);
    const { user, session } = await loginUser(a.email.toUpperCase(), PW);
    expect(user.displayName).toBe(a.displayName);
    expect(await findSession(session.token)).not.toBeNull();
  });

  it("gives the same error for a wrong password and an unknown email", async () => {
    const a = fresh();
    await registerUser(a);
    const wrong = await reject(loginUser(a.email, "wrong-password-here"));
    const unknown = await reject(loginUser("nobody@example.com", PW));
    expect(wrong).toMatchObject({ status: 401, code: "invalid_credentials" });
    expect(unknown).toMatchObject({ status: 401, code: "invalid_credentials" });
    expect((wrong as Error).message).toBe((unknown as Error).message);
  });

  it("never returns the password hash", async () => {
    const a = fresh();
    await registerUser(a);
    const { user } = await loginUser(a.email, PW);
    expect(user).not.toHaveProperty("passwordHash");
  });
});

describe("sessions", () => {
  it("ignores malformed tokens, unknown tokens, and revoked tokens", async () => {
    const { session } = await registerUser(fresh());
    expect(await findSession("garbage")).toBeNull();
    expect(await findSession("a".repeat(43))).toBeNull();
    await revokeSessionByToken(session.token);
    expect(await findSession(session.token)).toBeNull();
  });

  it("expires after the TTL", async () => {
    const { user } = await registerUser(fresh());
    const old = new Date(Date.now() - SESSION_TTL_MS - 60_000);
    const { token } = await createSession(user.id, old);
    expect(await findSession(token)).toBeNull();
    expect(await findSession(token, new Date(old.getTime() + 1000))).not.toBeNull();
  });

  it("stops resolving once the user is deleted", async () => {
    const a = fresh();
    const { session } = await registerUser(a);
    await deleteAccount((await findSession(session.token))!.user.id, PW);
    expect(await findSession(session.token)).toBeNull();
  });

  it("reports suspension only while a suspension is active", async () => {
    const { user, session } = await registerUser(fresh());
    const admin = (await registerUser(fresh())).user;
    const hour = 3_600_000;
    const add = (startsAt: Date, endsAt: Date | null) =>
      db.insert(suspensions).values({ userId: user.id, imposedBy: admin.id, reason: "t", startsAt, endsAt });

    expect((await findSession(session.token))?.suspended).toBe(false);

    await add(new Date(Date.now() - 2 * hour), new Date(Date.now() - hour)); // already ended
    await add(new Date(Date.now() + hour), null); // not started yet
    expect((await findSession(session.token))?.suspended).toBe(false);

    await add(new Date(Date.now() - hour), null); // indefinite and active
    expect((await findSession(session.token))?.suspended).toBe(true);
  });
});

describe("changing the password", () => {
  it("requires the current password", async () => {
    const { user, session } = await registerUser(fresh());
    const info = (await findSession(session.token))!;
    const err = await reject(changePassword(user.id, info.sessionId, "not-my-password", "another-long-pass"));
    expect(err).toMatchObject({ status: 403, code: "incorrect_password" });
  });

  it("signs out other devices but keeps the current one, and swaps the credential", async () => {
    const a = fresh();
    const { session: current } = await registerUser(a);
    const { session: other } = await loginUser(a.email, PW);
    const info = (await findSession(current.token))!;

    await changePassword(info.user.id, info.sessionId, PW, "a-brand-new-password");

    expect(await findSession(current.token)).not.toBeNull();
    expect(await findSession(other.token)).toBeNull();
    expect(await reject(loginUser(a.email, PW))).toMatchObject({ code: "invalid_credentials" });
    expect((await loginUser(a.email, "a-brand-new-password")).user.email).toBe(a.email);
  });
});

describe("updating the profile", () => {
  it("changes the display name without a password", async () => {
    const { user } = await registerUser(fresh());
    const updated = await updateProfile(user.id, { displayName: "renamed_user" });
    expect(updated.displayName).toBe("renamed_user");
  });

  it("requires the password to change email, and normalises it", async () => {
    const { user } = await registerUser(fresh());
    expect(await reject(updateProfile(user.id, { email: "x@example.com" }))).toMatchObject({
      status: 403,
      code: "password_required",
    });
    expect(await reject(updateProfile(user.id, { email: "x@example.com", currentPassword: "bad-password-1" }))).toMatchObject({
      code: "incorrect_password",
    });
    const updated = await updateProfile(user.id, { email: "Moved@Example.com", currentPassword: PW });
    expect(updated.email).toBe("moved@example.com");
  });

  it("does not demand a password when the email is unchanged", async () => {
    const a = fresh();
    const { user } = await registerUser(a);
    const updated = await updateProfile(user.id, { email: a.email.toUpperCase(), displayName: "same_email_ok" });
    expect(updated.email).toBe(a.email);
  });

  it("reports conflicts with other users", async () => {
    const a = fresh();
    const b = fresh();
    await registerUser(a);
    const { user } = await registerUser(b);
    expect(await reject(updateProfile(user.id, { displayName: a.displayName }))).toMatchObject({ code: "display_name_taken" });
    expect(await reject(updateProfile(user.id, { email: a.email, currentPassword: PW }))).toMatchObject({ code: "email_taken" });
  });
});

describe("deleting the account", () => {
  it("requires the password", async () => {
    const { user } = await registerUser(fresh());
    expect(await reject(deleteAccount(user.id, "wrong-password-1"))).toMatchObject({ code: "incorrect_password" });
  });

  it("anonymises the row, blocks login, kills sessions, and frees the email", async () => {
    const a = fresh();
    const { user } = await registerUser(a);
    await loginUser(a.email, PW);
    await deleteAccount(user.id, PW);

    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.email).not.toContain(a.email);
    expect(row?.displayName).toMatch(/^deleted-/);
    expect(await db.select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);
    expect(await reject(loginUser(a.email, PW))).toMatchObject({ code: "invalid_credentials" });

    const again = await registerUser({ ...a, displayName: "second_life" }); // email and name reusable
    expect(again.user.id).not.toBe(user.id);
  });

  it("refuses to delete the last admin, but allows it once another exists", async () => {
    await db.execute(sql`UPDATE users SET role = 'user' WHERE role = 'admin'`);
    const a = (await registerUser(fresh())).user;
    await db.update(users).set({ role: "admin" }).where(eq(users.id, a.id));

    expect(await reject(deleteAccount(a.id, PW))).toMatchObject({ status: 409, code: "last_admin" });

    const b = (await registerUser(fresh())).user;
    await db.update(users).set({ role: "admin" }).where(eq(users.id, b.id));
    await expect(deleteAccount(a.id, PW)).resolves.toBeUndefined();
  });
});

describe("password reset", () => {
  const tokenFrom = (m: Mail) => m.text.match(/token=([A-Za-z0-9_-]{43})/)?.[1] ?? "";

  it("sends nothing and reveals nothing for unknown emails", async () => {
    await expect(requestPasswordReset("ghost@example.com")).resolves.toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it("emails a link, stores only the token hash, and resets the password", async () => {
    const a = fresh();
    const { user } = await registerUser(a);
    await requestPasswordReset(a.email.toUpperCase());

    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(a.email);
    const token = tokenFrom(sent[0]!);
    expect(token).toHaveLength(43);

    const rows = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(hashToken(token));

    await confirmPasswordReset(token, "my-new-password-1");
    expect((await loginUser(a.email, "my-new-password-1")).user.id).toBe(user.id);
    expect(await reject(loginUser(a.email, PW))).toMatchObject({ code: "invalid_credentials" });
  });

  it("signs out every existing session on reset", async () => {
    const a = fresh();
    const { session } = await registerUser(a);
    await requestPasswordReset(a.email);
    await confirmPasswordReset(tokenFrom(sent[0]!), "my-new-password-1");
    expect(await findSession(session.token)).toBeNull();
  });

  it("is single use", async () => {
    const a = fresh();
    await registerUser(a);
    await requestPasswordReset(a.email);
    const token = tokenFrom(sent[0]!);
    await confirmPasswordReset(token, "my-new-password-1");
    expect(await reject(confirmPasswordReset(token, "yet-another-password"))).toMatchObject({
      status: 400,
      code: "invalid_or_expired_token",
    });
  });

  it("is single use even when raced", async () => {
    const a = fresh();
    await registerUser(a);
    await requestPasswordReset(a.email);
    const token = tokenFrom(sent[0]!);
    const results = await Promise.allSettled([
      confirmPasswordReset(token, "racer-password-one"),
      confirmPasswordReset(token, "racer-password-two"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("rejects expired and unknown tokens", async () => {
    const a = fresh();
    const { user } = await registerUser(a);
    await requestPasswordReset(a.email);
    const token = tokenFrom(sent[0]!);
    await db
      .update(passwordResetTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(passwordResetTokens.userId, user.id));
    expect(await reject(confirmPasswordReset(token, "my-new-password-1"))).toMatchObject({ code: "invalid_or_expired_token" });
    expect(await reject(confirmPasswordReset("z".repeat(43), "my-new-password-1"))).toMatchObject({ code: "invalid_or_expired_token" });
  });

  it("invalidates an earlier link when a newer one is requested", async () => {
    const a = fresh();
    await registerUser(a);
    await requestPasswordReset(a.email);
    await requestPasswordReset(a.email);
    expect(sent).toHaveLength(2);
    expect(await reject(confirmPasswordReset(tokenFrom(sent[0]!), "my-new-password-1"))).toMatchObject({ code: "invalid_or_expired_token" });
    await expect(confirmPasswordReset(tokenFrom(sent[1]!), "my-new-password-1")).resolves.toBeUndefined();
  });

  it("does not reveal mail delivery failures", async () => {
    const a = fresh();
    await registerUser(a);
    setMailer({ send: async () => Promise.reject(new Error("smtp down")) });
    try {
      await expect(requestPasswordReset(a.email)).resolves.toBeUndefined();
    } finally {
      setMailer({ send: async (m) => void sent.push(m) });
    }
  });
});
