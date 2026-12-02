import { and, count, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { emailVerificationTokens, passwordResetTokens, sessions, users } from "@/db/schema";
import { HttpError } from "@/lib/authz";
import { SITE_NAME } from "@/lib/brand";
import { logError } from "@/lib/log";
import { deleteFiles } from "@/modules/images/service";
import { eraseUserContent } from "./erase";
import { getMailer } from "./mailer";
import { lockAdminChanges, otherAdminCount } from "./role-lock";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "./password";
import { type PublicUser, createSession, revokeUserSessions } from "./sessions";
import { hashToken, newToken } from "./tokens";

const PUBLIC_COLUMNS = {
  id: users.id,
  email: users.email,
  displayName: users.displayName,
  role: users.role,
  emailVerified: sql<boolean>`${users.emailVerifiedAt} is not null`,
};

export const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
const appUrl = () => process.env.APP_URL ?? "http://localhost:3000";

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const invalidCredentials = () =>
  new HttpError(401, "invalid_credentials", "Incorrect email or password.");

/** Turn a unique-index violation into a friendly 409; rethrow anything else. */
function mapUniqueViolation(e: unknown): unknown {
  // drizzle wraps driver errors; the Postgres error is on `cause`.
  const pg = ((e as { cause?: unknown })?.cause ?? e) as { code?: string; constraint_name?: string };
  if (pg?.code !== "23505") return e;
  const constraint = pg.constraint_name ?? "";
  if (constraint.includes("display_name"))
    return new HttpError(409, "display_name_taken", "That display name is taken.");
  if (constraint.includes("email"))
    return new HttpError(409, "email_taken", "An account with that email already exists.");
  return e;
}

export async function registerUser(input: { email: string; displayName: string; password: string }) {
  const passwordHash = await hashPassword(input.password);
  let user: PublicUser | undefined;
  try {
    [user] = await db
      .insert(users)
      .values({ email: normalizeEmail(input.email), displayName: input.displayName, passwordHash })
      .returning(PUBLIC_COLUMNS);
  } catch (e) {
    throw mapUniqueViolation(e);
  }
  if (!user) throw new Error("Insert returned no row");
  return { user, session: await createSession(user.id) };
}

export async function loginUser(emailRaw: string, password: string) {
  const email = normalizeEmail(emailRaw);
  const [row] = await db
    .select({ ...PUBLIC_COLUMNS, passwordHash: users.passwordHash })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.deletedAt)))
    .limit(1);

  if (!row) {
    await verifyAgainstDummy(password); // same cost as a real check; no account enumeration by timing
    throw invalidCredentials();
  }
  if (!(await verifyPassword(row.passwordHash, password))) throw invalidCredentials();

  const { passwordHash: _omit, ...user } = row;
  return { user, session: await createSession(user.id) };
}

async function requirePassword(userId: string, password: string): Promise<void> {
  const [row] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);
  if (!row || !(await verifyPassword(row.passwordHash, password))) {
    throw new HttpError(403, "incorrect_password", "That password is incorrect.");
  }
}

export async function updateProfile(
  userId: string,
  patch: { displayName?: string; email?: string; currentPassword?: string },
): Promise<PublicUser> {
  const [current] = await db.select(PUBLIC_COLUMNS).from(users).where(eq(users.id, userId)).limit(1);
  if (!current) throw new HttpError(404, "not_found");

  const newEmail = patch.email === undefined ? undefined : normalizeEmail(patch.email);
  if (newEmail !== undefined && newEmail !== current.email) {
    // Changing the email is a sensitive action: re-prove knowledge of the password.
    if (!patch.currentPassword) {
      throw new HttpError(403, "password_required", "Enter your password to change your email.");
    }
    await requirePassword(userId, patch.currentPassword);
  }

  try {
    const [updated] = await db
      .update(users)
      .set({
        ...(patch.displayName !== undefined && { displayName: patch.displayName }),
        ...(newEmail !== undefined && { email: newEmail }),
        // A new address has not been proven yet.
        ...(newEmail !== undefined && newEmail !== current.email && { emailVerifiedAt: null }),
      })
      .where(eq(users.id, userId))
      .returning(PUBLIC_COLUMNS);
    return updated ?? current;
  } catch (e) {
    throw mapUniqueViolation(e);
  }
}

/** Change the password and sign out every other device. */
export async function changePassword(
  userId: string,
  currentSessionId: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await requirePassword(userId, currentPassword);
  const passwordHash = await hashPassword(newPassword);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, userId));
    await tx.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)));
  });
}

/**
 * Soft-delete: the row stays (comments and submissions reference it) but is anonymised and can
 * no longer sign in. What happens to their public content is an open product question.
 */
export async function deleteAccount(userId: string, password: string): Promise<void> {
  await requirePassword(userId, password);

  const imageKeys = await db.transaction(async (tx) => {
    // Checked under the same lock as role changes, so a concurrent demotion cannot leave no admin.
    await lockAdminChanges(tx);
    const [me] = await tx.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
    if (me?.role === "admin" && (await otherAdminCount(tx, userId)) === 0) {
      throw new HttpError(409, "last_admin", "You are the only admin. Promote someone else first.");
    }
    await tx
      .update(users)
      .set({
        deletedAt: new Date(),
        email: `deleted+${userId}@invalid.invalid`,
        displayName: `deleted-${userId.slice(0, 8)}`,
        passwordHash: "!", // matches no verifier
      })
      .where(eq(users.id, userId));
    await tx.delete(sessions).where(eq(sessions.userId, userId));
    await tx.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, userId));
    await tx.delete(emailVerificationTokens).where(eq(emailVerificationTokens.userId, userId));
    // Their work and comments go with the account (the moderation log stays; see erase.ts).
    return eraseUserContent(tx, userId);
  });
  // After the commit, so a rollback never leaves a row pointing at a missing file. If this is
  // interrupted the files are orphans, which the maintenance job does not see (their rows are
  // gone), so failures are logged by deleteFiles for the operator.
  await deleteFiles(imageKeys);
}

/**
 * Always completes silently, whether or not the email exists, so the endpoint cannot be used to
 * discover which emails are registered.
 */
export async function requestPasswordReset(emailRaw: string): Promise<void> {
  const email = normalizeEmail(emailRaw);
  const [user] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.deletedAt)))
    .limit(1);
  if (!user) return;

  const token = newToken();
  await db.transaction(async (tx) => {
    await tx
      .delete(passwordResetTokens)
      .where(and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.usedAt)));
    await tx.insert(passwordResetTokens).values({
      id: hashToken(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + RESET_TTL_MS),
    });
  });

  try {
    await getMailer().send({
      to: user.email,
      subject: `Reset your ${SITE_NAME} password`,
      text: `Use this link to choose a new password (valid for 1 hour):\n\n${appUrl()}/reset-password?token=${token}\n\nIf you didn't ask for this, you can ignore this email.`,
    });
  } catch (e) {
    // Never surface mail failures to the caller: that would reveal that the account exists.
    logError("mail_failed", e, { kind: "password_reset" }, { omitMessage: true });
  }
}

/** Consume a reset token (single use, atomic) and set the new password. Signs out everywhere. */
export async function confirmPasswordReset(token: string, newPassword: string): Promise<void> {
  const passwordHash = await hashPassword(newPassword);
  await db.transaction(async (tx) => {
    // Claiming the token with a conditional UPDATE makes it single-use even under concurrency.
    const [claimed] = await tx
      .update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(passwordResetTokens.id, hashToken(token)),
          isNull(passwordResetTokens.usedAt),
          sql`${passwordResetTokens.expiresAt} > now()`,
        ),
      )
      .returning({ userId: passwordResetTokens.userId });
    if (!claimed) {
      throw new HttpError(400, "invalid_or_expired_token", "This reset link is invalid or has expired.");
    }
    await tx
      .update(users)
      // Receiving the reset link also proves control of the address.
      .set({ passwordHash, emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
      .where(and(eq(users.id, claimed.userId), isNull(users.deletedAt)));
    await tx.delete(sessions).where(eq(sessions.userId, claimed.userId));
  });
}

export { revokeUserSessions };
