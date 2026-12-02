import nodemailer, { type Transporter } from "nodemailer";
import { SITE_NAME } from "@/lib/brand";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** Development mailer: prints the message (including links) to the server console. */
class ConsoleMailer implements Mailer {
  async send(mail: Mail): Promise<void> {
    if (process.env.NODE_ENV === "production") {
      // Fail loudly rather than silently dropping, or logging, account links.
      throw new Error("No mail provider is configured for production (set SMTP_URL and MAIL_FROM).");
    }
    console.log(`\n[mail] to: ${mail.to}\n[mail] subject: ${mail.subject}\n${mail.text}\n`);
  }
}

/**
 * Sends through any SMTP server (Amazon SES, Postmark, Resend, SendGrid, Mailgun, Google Workspace
 * relay...), so the choice of provider is just configuration: SMTP_URL such as
 * `smtps://user:password@smtp.example.com:465`, and MAIL_FROM.
 */
export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;

  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport({
      url: smtpUrl,
      // Bounded, so a dead mail server cannot hold a request open for minutes.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  async send(mail: Mail): Promise<void> {
    await this.transport.sendMail({ from: this.from, to: mail.to, subject: mail.subject, text: mail.text });
  }
}

let current: Mailer | undefined;

/** SMTP when SMTP_URL is set, otherwise the console (development) mailer. */
export function getMailer(): Mailer {
  current ??= process.env.SMTP_URL
    ? new SmtpMailer(process.env.SMTP_URL, process.env.MAIL_FROM ?? `${SITE_NAME} <no-reply@localhost>`)
    : new ConsoleMailer();
  return current;
}

/**
 * True only on a development server that has no SMTP configured, where "sending" an email just
 * prints it to the server console. Used to show confirmation links in the page itself, since
 * nobody has an inbox to check. Never true in production or when a mailer has been swapped in.
 */
export function isDevConsoleMailer(): boolean {
  return process.env.NODE_ENV === "development" && getMailer() instanceof ConsoleMailer;
}

/** Swap the mailer (a capturing fake in tests). */
export function setMailer(mailer: Mailer | undefined): void {
  current = mailer;
}
