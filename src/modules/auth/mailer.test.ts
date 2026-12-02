import { type AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SmtpMailer, getMailer, setMailer } from "./mailer";

// A real SMTP conversation against an in-process server, so the wire protocol (not a mock of our
// own code) is what is being tested.

interface Received {
  raw: string;
  from: string | false;
  to: string[];
  user?: string;
}

let server: SMTPServer;
let port: number;
let received: Received[] = [];
const goodAuth = { user: "mailer", pass: "s3cret" };

beforeAll(async () => {
  server = new SMTPServer({
    authOptional: false,
    allowInsecureAuth: true, // local test server, no TLS
    disabledCommands: ["STARTTLS"],
    onAuth(auth, _session, cb) {
      if (auth.username === goodAuth.user && auth.password === goodAuth.pass) cb(null, { user: auth.username });
      else cb(new Error("Invalid credentials"));
    },
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", () => {
        received.push({
          raw: Buffer.concat(chunks).toString("utf8"),
          from: session.envelope.mailFrom && session.envelope.mailFrom.address,
          to: session.envelope.rcptTo.map((r) => r.address),
          user: (session.user as string | undefined) ?? undefined,
        });
        cb();
      });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
afterEach(() => {
  received = [];
  setMailer(undefined);
  vi.unstubAllEnvs();
});

const url = (auth = `${goodAuth.user}:${goodAuth.pass}`) => `smtp://${auth}@127.0.0.1:${port}`;

describe("SmtpMailer", () => {
  it("delivers the message with the right sender, recipient, subject and body", async () => {
    const mailer = new SmtpMailer(url(), "Example Site <no-reply@flair.test>");
    await mailer.send({ to: "person@example.com", subject: "Hello there", text: "Line one\nhttps://flair.test/verify-email?token=abc" });

    expect(received).toHaveLength(1);
    const m = received[0]!;
    expect(m.from).toBe("no-reply@flair.test");
    expect(m.to).toEqual(["person@example.com"]);
    expect(m.user).toBe("mailer"); // authenticated
    expect(m.raw).toMatch(/^From: Example Site <no-reply@flair.test>/m);
    expect(m.raw).toMatch(/^To: person@example.com/m);
    expect(m.raw).toMatch(/^Subject: Hello there/m);
    expect(m.raw).toContain("https://flair.test/verify-email?token=abc");
  });

  it("can't be talked into sending to extra recipients through the subject or address", async () => {
    const mailer = new SmtpMailer(url(), "Example Site <no-reply@flair.test>");
    await mailer.send({ to: "person@example.com", subject: "Hi\r\nBcc: attacker@example.com", text: "body" });
    expect(received[0]!.to).toEqual(["person@example.com"]);
    expect(received[0]!.raw).not.toMatch(/^Bcc:/im);
  });

  it("carries non-ASCII text intact", async () => {
    const mailer = new SmtpMailer(url(), "Example Site <no-reply@flair.test>");
    await mailer.send({ to: "person@example.com", subject: "Café ✨", text: "Grüße — 你好" });
    expect(received).toHaveLength(1);
    expect(received[0]!.raw).toMatch(/^Subject: =\?UTF-8\?/m); // encoded properly
  });

  it("throws when the credentials are wrong, instead of pretending to send", async () => {
    const mailer = new SmtpMailer(url("mailer:wrong"), "x@flair.test");
    await expect(mailer.send({ to: "a@example.com", subject: "s", text: "t" })).rejects.toThrow();
    expect(received).toHaveLength(0);
  });

  it("throws when the server is unreachable", async () => {
    const mailer = new SmtpMailer("smtp://u:p@127.0.0.1:1", "x@flair.test");
    await expect(mailer.send({ to: "a@example.com", subject: "s", text: "t" })).rejects.toThrow();
  });
});

describe("choosing a mailer", () => {
  it("uses SMTP when SMTP_URL is set", async () => {
    vi.stubEnv("SMTP_URL", url());
    vi.stubEnv("MAIL_FROM", "Flair <f@flair.test>");
    await getMailer().send({ to: "a@example.com", subject: "via env", text: "t" });
    expect(received[0]!.raw).toMatch(/^From: Flair <f@flair.test>/m);
  });

  it("falls back to the console mailer in development, and refuses in production", async () => {
    vi.stubEnv("SMTP_URL", "");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.stubEnv("NODE_ENV", "development");
    await getMailer().send({ to: "a@example.com", subject: "dev", text: "link" });
    expect(log).toHaveBeenCalled();
    log.mockRestore();

    setMailer(undefined);
    vi.stubEnv("NODE_ENV", "production");
    await expect(getMailer().send({ to: "a@example.com", subject: "s", text: "t" })).rejects.toThrow(/SMTP_URL/);
  });

  it("can be swapped for a fake and put back", async () => {
    const sent: string[] = [];
    setMailer({ send: async (m) => void sent.push(m.subject) });
    await getMailer().send({ to: "a@example.com", subject: "captured", text: "t" });
    expect(sent).toEqual(["captured"]);
  });
});
