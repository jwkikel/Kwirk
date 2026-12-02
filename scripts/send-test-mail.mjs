// Sends one test message through the configured mail server, the same way the site does, so you can
// check delivery and look at the authentication results in the received message's headers.
//
//   SMTP_URL=... MAIL_FROM=... node scripts/send-test-mail.mjs you@your-inbox.com
//
// In Gmail, open the message, then the three dots, then "Show original": SPF, DKIM and DMARC should
// each say PASS. Run it from the production image too (`node scripts/send-test-mail.mjs ...`), since
// that is where the mail will really come from.

import nodemailer from "nodemailer";

const to = process.argv[2];
const smtp = process.env.SMTP_URL;
const from = process.env.MAIL_FROM;
if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || !smtp || !from) {
  console.error("Usage: SMTP_URL=... MAIL_FROM=... node scripts/send-test-mail.mjs recipient@example.com");
  process.exit(2);
}

const transport = nodemailer.createTransport({ url: smtp, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
try {
  const info = await transport.sendMail({
    from,
    to,
    subject: "MegaFlair mail test",
    text: "This is a test message from MegaFlair. If you can read it in your inbox (not spam), delivery works.\n",
  });
  console.log(`Accepted by the mail server for: ${info.accepted.join(", ") || "(nobody)"}`);
  if (info.rejected.length > 0) console.log(`Rejected: ${info.rejected.join(", ")}`);
  console.log(`Server response: ${info.response}`);
  console.log("Now check that it arrived in the inbox, and that SPF, DKIM and DMARC all pass in the message headers.");
  process.exit(info.rejected.length > 0 ? 1 : 0);
} catch (e) {
  // The error text can include the server's explanation but never the password (nodemailer omits it).
  console.error(`Sending failed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
