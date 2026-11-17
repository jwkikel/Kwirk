export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** Development mailer: prints the message (including reset links) to the server console. */
class ConsoleMailer implements Mailer {
  async send(mail: Mail): Promise<void> {
    if (process.env.NODE_ENV === "production") {
      // Fail loudly rather than silently dropping, or logging, password reset links.
      throw new Error("No mail provider is configured for production.");
    }
    console.log(`\n[mail] to: ${mail.to}\n[mail] subject: ${mail.subject}\n${mail.text}\n`);
  }
}

let current: Mailer = new ConsoleMailer();

export const getMailer = (): Mailer => current;

/** Swap the mailer (a real provider in production, a capturing fake in tests). */
export function setMailer(mailer: Mailer): void {
  current = mailer;
}
