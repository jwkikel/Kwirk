import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { emailVerificationTokens, users } from "@/db/schema";
import { HttpError } from "@/lib/authz";
import { SITE_NAME } from "@/lib/brand";
import { logError } from "@/lib/log";
import { getMailer, isDevConsoleMailer } from "./mailer";
import { hashToken, newToken } from "./tokens";

// Email verification. A link is sent to the address on the account; opening it and confirming
// proves the person controls that address. Tokens are single use, expire, and are bound to the
// exact address they were sent to, so changing the address invalidates earlier links.

export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const appUrl = () => process.env.APP_URL ?? "http://localhost:3000";

export interface SendResult {
  /** False when the address is already verified (nothing was sent). */
  sent: boolean;
  /** Development only (no SMTP configured): the link itself, because there is no inbox to open. */
  devLink?: string;
}

/**
 * Send (or re-send) the verification email to the account's current address. Earlier unused links
 * stop working. Throws a 503 if the mail could not be handed to the mail server, so the user is
 * told rather than left waiting.
 */
export async function sendVerificationEmail(userId: string): Promise<SendResult> {
  const [user] = await db
    .select({ email: users.email, verifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);
  if (!user) throw new HttpError(404, "not_found");
  if (user.verifiedAt) return { sent: false };

  const token = newToken();
  await db.transaction(async (tx) => {
    await tx
      .delete(emailVerificationTokens)
      .where(and(eq(emailVerificationTokens.userId, userId), isNull(emailVerificationTokens.usedAt)));
    await tx.insert(emailVerificationTokens).values({
      id: hashToken(token),
      userId,
      email: user.email,
      expiresAt: new Date(Date.now() + VERIFY_TTL_MS),
    });
  });

  const link = `${appUrl()}/verify-email?token=${token}`;
  try {
    await getMailer().send({
      to: user.email,
      subject: `Confirm your email for ${SITE_NAME}`,
      text: `Confirm your email address to submit work, comment, and report on ${SITE_NAME} (the link is valid for 24 hours):\n\n${link}\n\nIf you didn't create an account, you can ignore this email.`,
    });
  } catch (e) {
    logError("mail_failed", e, { kind: "email_verification" }, { omitMessage: true });
    throw new HttpError(503, "mail_failed", "We couldn't send the email right now. Please try again in a few minutes.");
  }
  return { sent: true, ...(isDevConsoleMailer() && { devLink: link }) };
}

/**
 * Consume a token (atomically, once) and mark the address verified. The token only counts if the
 * account still has the address it was sent to.
 */
export async function confirmEmail(token: string): Promise<void> {
  const invalid = () => new HttpError(400, "invalid_or_expired_token", "This confirmation link is invalid or has expired.");
  await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(emailVerificationTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(emailVerificationTokens.id, hashToken(token)),
          isNull(emailVerificationTokens.usedAt),
          sql`${emailVerificationTokens.expiresAt} > now()`,
        ),
      )
      .returning({ userId: emailVerificationTokens.userId, email: emailVerificationTokens.email });
    if (!claimed) throw invalid();

    const updated = await tx
      .update(users)
      .set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
      .where(and(eq(users.id, claimed.userId), eq(users.email, claimed.email), isNull(users.deletedAt)))
      .returning({ id: users.id });
    // The address changed (or the account was deleted) since the link was sent: roll the claim back
    // by failing, and treat the link as invalid.
    if (updated.length === 0) throw invalid();
  });
}
