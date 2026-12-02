// Checks a deployment `.env` file BEFORE it reaches the server, so the first deploy does not fail
// (or worse, start with a placeholder password) for a reason that could have been caught on your PC.
// Read-only. deploy/ship.ps1 runs it on the server's .env automatically; you can also run it yourself:
//
//   node scripts/check-deploy-env.mjs                      checks deploy/.env
//   node scripts/check-deploy-env.mjs path\to\.env --ip 203.0.113.10
//   node scripts/check-deploy-env.mjs .env --skip-dns      offline
//
// --ip is the server's public address: the site's DNS record must point at it, or the HTTPS
// certificate cannot be issued. Exit code 0: nothing failed (warnings are worth reading). 1: at least
// one FAIL. 2: usage problem. The rules mirror the app's own startup check (src/lib/env.ts) and the
// required settings in deploy/docker-compose.yml; tests keep all three in step.

import { readFileSync, statSync } from "node:fs";
import { resolve4, resolve6 } from "node:dns/promises";
import { pathToFileURL } from "node:url";

/** The settings the Compose file requires (it refuses to start without them). */
export const REQUIRED = [
  "SITE_ADDRESS",
  "APP_URL",
  "POSTGRES_PASSWORD",
  "SMTP_URL",
  "MAIL_FROM",
  "CRON_SECRET",
  "RESTIC_REPOSITORY",
  "RESTIC_PASSWORD",
];

export const KNOWN = new Set([
  ...REQUIRED,
  "CONTACT_EMAIL",
  "OPENAI_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "MAINTENANCE_HEARTBEAT_URL",
  "BACKUP_HEARTBEAT_URL",
  "IMAGE_TAG", // written by deploy/ship.ps1
  "HTTP_PORT",
  "HTTPS_PORT",
]);

// ---- parsing ----

/** Parses KEY=VALUE lines the way Docker Compose reads .env files. Returns { values, problems }. */
export function parseEnv(text) {
  const values = {};
  const problems = [];
  const seen = new Set();
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m) {
      problems.push(`line ${i + 1}: not in KEY=value form`);
      return;
    }
    const [, key, rest] = m;
    let value = rest.trim();
    if (/^(["']).*\1$/.test(value) && value.length >= 2) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "").trim(); // an unquoted value ends at " #"
    if (seen.has(key)) problems.push(`${key} is set more than once (line ${i + 1}); the last one wins`);
    seen.add(key);
    values[key] = value;
  });
  return { values, problems };
}

// ---- helpers shared with the app's rules ----

/** The address inside `Name <addr@host>` (or a bare address), lower-cased, or null. Same rule as src/lib/env.ts. */
export function mailFromAddress(value) {
  const text = (value ?? "").trim();
  const m = /<([^<>\s]+)>\s*$/.exec(text) ?? /^([^\s<>]+)$/.exec(text);
  const address = m?.[1]?.toLowerCase();
  if (!address || !/^[^\s@<>",]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(address)) return null;
  if (/\.(invalid|local|localhost)$/.test(address)) return null;
  return address;
}

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const PLACEHOLDER_DOMAIN = /(^|\.)(example\.(com|net|org)|example|test|invalid|local|localhost)$/;
const sameOrSubdomain = (host, site) => host === site || host.endsWith(`.${site}`);

function urlOrNull(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

// ---- evaluation: a pure function over the parsed settings ----

/**
 * Returns [{ level: "pass"|"warn"|"fail", key, text }]. `env` is the parsed values.
 * `platform` is only for the file-permission check, which the CLI does separately.
 */
export function evaluateEnv(env) {
  const out = [];
  const add = (level, key, text) => out.push({ level, key, text });
  const get = (k) => (env[k] ?? "").trim();

  // Everything required is present.
  for (const key of REQUIRED) if (get(key) === "") add("fail", key, "is empty. It is required.");

  // The site address and URL.
  const site = get("SITE_ADDRESS").toLowerCase();
  if (site) {
    if (!HOSTNAME.test(site)) add("fail", "SITE_ADDRESS", `"${site}" is not a plain domain name (no https://, no path, no port; for example kwirk.app).`);
    else if (PLACEHOLDER_DOMAIN.test(site)) add("fail", "SITE_ADDRESS", `"${site}" is a placeholder or reserved domain. Use your real domain.`);
    else if (site !== get("SITE_ADDRESS")) add("warn", "SITE_ADDRESS", "has capital letters; domain names are lower case.");
    else add("pass", "SITE_ADDRESS", site);
  }
  const appUrl = get("APP_URL");
  if (appUrl) {
    const u = urlOrNull(appUrl);
    if (!u || u.protocol !== "https:") add("fail", "APP_URL", "must be an https:// address (links in emails must not travel over http).");
    else if (site && u.hostname.toLowerCase() !== site) add("fail", "APP_URL", `points at ${u.hostname}, but SITE_ADDRESS is ${site}. They must be the same domain.`);
    else if (u.pathname !== "/" && u.pathname !== "") add("warn", "APP_URL", `has a path (${u.pathname}); it should be just the domain, for example https://${u.hostname}.`);
    else add("pass", "APP_URL", appUrl);
  }

  // Passwords and secrets.
  const pg = get("POSTGRES_PASSWORD");
  if (pg) {
    if (!/^[A-Za-z0-9]+$/.test(pg)) add("fail", "POSTGRES_PASSWORD", "must be letters and digits only: it is placed inside a database URL, where other characters break it. Generate one with: openssl rand -hex 24");
    else if (pg.length < 12) add("fail", "POSTGRES_PASSWORD", "is too short (use at least 20 characters).");
    else if (pg.length < 20) add("warn", "POSTGRES_PASSWORD", "is shorter than 20 characters.");
    else add("pass", "POSTGRES_PASSWORD", "set");
  }
  const cron = get("CRON_SECRET");
  if (cron) {
    if (cron.length < 24) add("fail", "CRON_SECRET", "must be at least 24 characters, or the maintenance endpoint does not exist.");
    else add("pass", "CRON_SECRET", "set");
  }
  const restic = get("RESTIC_PASSWORD");
  if (restic) {
    if (restic.length < 16) add("fail", "RESTIC_PASSWORD", "is too short (use at least 20 characters). It encrypts every backup.");
    else add("pass", "RESTIC_PASSWORD", "set (keep a copy in a password manager: without it the backups cannot be read)");
  }
  const secrets = [["POSTGRES_PASSWORD", pg], ["CRON_SECRET", cron], ["RESTIC_PASSWORD", restic]].filter(([, v]) => v);
  for (let i = 0; i < secrets.length; i++)
    for (let j = i + 1; j < secrets.length; j++)
      if (secrets[i][1] === secrets[j][1]) add("warn", secrets[j][0], `is the same value as ${secrets[i][0]}. Use a different secret for each.`);

  // Email.
  const smtp = get("SMTP_URL");
  if (smtp) {
    const u = urlOrNull(smtp);
    const authority = smtp.replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0] ?? "";
    if (!u || !/^smtps?:$/.test(u.protocol)) add("fail", "SMTP_URL", "must start with smtp:// or smtps:// (smtps://user:password@host:465 for most providers).");
    else if ((authority.match(/@/g) ?? []).length > 1) add("fail", "SMTP_URL", "contains an @ or other special character in the password. Percent-encode it (for example @ becomes %40).");
    else if (/(^|\.)(provider\.example|example\.(com|net|org))$/.test(u.hostname) || /^username$/i.test(decodeURIComponent(u.username)) || /^password$/i.test(decodeURIComponent(u.password))) add("fail", "SMTP_URL", "still has the template's placeholder host or credentials.");
    else if (!u.username) add("warn", "SMTP_URL", "has no username. Almost every provider requires one.");
    else add("pass", "SMTP_URL", `${u.protocol}//${u.hostname}${u.port ? ":" + u.port : ""}`);
  }
  const from = get("MAIL_FROM");
  const fromAddr = from ? mailFromAddress(from) : null;
  if (from) {
    if (!fromAddr) add("fail", "MAIL_FROM", "needs a real sender address on your domain, for example Kwirk <no-reply@kwirk.app>. The app refuses to start otherwise.");
    else if (site && !sameOrSubdomain(fromAddr.split("@")[1], site)) add("warn", "MAIL_FROM", `uses ${fromAddr.split("@")[1]}, which is not ${site}. Mail from another domain needs its own SPF, DKIM and DMARC records, and looks less trustworthy.`);
    else add("pass", "MAIL_FROM", fromAddr);
  }
  const contact = get("CONTACT_EMAIL");
  if (contact === "") add("warn", "CONTACT_EMAIL", "is empty, so the guidelines and privacy pages show no address for copyright notices or privacy requests.");
  else if (!/^[^\s@<>]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(contact)) add("fail", "CONTACT_EMAIL", "is not a valid email address.");
  else if (site && !sameOrSubdomain(contact.split("@")[1].toLowerCase(), site)) add("warn", "CONTACT_EMAIL", `is not on ${site}. That is allowed, but check the mailbox really receives mail.`);
  else add("pass", "CONTACT_EMAIL", `${contact} (check that it receives mail: send it a test message from outside)`);

  // Backups.
  const repo = get("RESTIC_REPOSITORY");
  if (repo) {
    if (/your-backup-bucket|example\.(com|net|org)|\/srv\/megaflair-backups/i.test(repo)) add("fail", "RESTIC_REPOSITORY", "still has the template's placeholder bucket or host.");
    else if (/^s3:/i.test(repo)) {
      if (/^s3:http:\/\//i.test(repo)) add("warn", "RESTIC_REPOSITORY", "uses plain http. Backups should travel over https.");
      if (!get("AWS_ACCESS_KEY_ID") || !get("AWS_SECRET_ACCESS_KEY")) add("fail", "AWS_ACCESS_KEY_ID", "and AWS_SECRET_ACCESS_KEY are required for an s3: backup repository (the bucket's access key).");
      else add("pass", "RESTIC_REPOSITORY", "s3 repository with a bucket key");
    } else if (/^rest:https:\/\//i.test(repo)) add("pass", "RESTIC_REPOSITORY", "rest server over https (credentials go in the URL)");
    else if (/^(sftp|b2|azure|gs|swift|rclone):/i.test(repo)) add("fail", "RESTIC_REPOSITORY", `"${repo.split(":")[0]}:" repositories need extra credentials or keys that this setup does not pass to the backup container. Use an S3-compatible bucket: s3:https://<endpoint>/<bucket>.`);
    else add("fail", "RESTIC_REPOSITORY", "looks like a local path or an unknown type. A path inside the backup container is lost with it, so the backups would not survive the server. Use s3:https://<endpoint>/<bucket>.");
  }

  // Optional pieces.
  for (const key of ["MAINTENANCE_HEARTBEAT_URL", "BACKUP_HEARTBEAT_URL"]) {
    const v = get(key);
    if (v === "") add("warn", key, "is empty. Without a heartbeat monitor you will not be told if this job silently stops.");
    else if (urlOrNull(v)?.protocol !== "https:") add("fail", key, "must be an https:// ping URL from your monitoring service.");
    else add("pass", key, "set");
  }
  if (get("OPENAI_API_KEY") === "") add("warn", "OPENAI_API_KEY", "is empty: submissions are not screened automatically, so moderators get no content hints (optional).");
  for (const [key, expected] of [["HTTP_PORT", "80"], ["HTTPS_PORT", "443"]]) {
    const v = get(key);
    if (v !== "" && v !== expected) add("warn", key, `is ${v}, not ${expected}. Let's Encrypt can only issue certificates on ports 80 and 443; use other ports only for local trials.`);
  }
  return out;
}

/** Warnings about the file itself: unknown names (usually typos). */
export function evaluateKeys(values) {
  return Object.keys(values)
    .filter((k) => !KNOWN.has(k))
    .map((k) => ({ level: "warn", key: k, text: "is not a setting this stack uses (a typo?). It is ignored." }));
}

// ---- DNS ----

export async function checkDns(site, expectedIp) {
  let v4 = [];
  let v6 = [];
  try { v4 = await resolve4(site); } catch (e) { if (!["ENODATA", "ENOTFOUND"].includes(e.code)) return [{ level: "warn", key: "DNS", text: `could not look up ${site} (${e.code ?? e.message}). Check it yourself.` }]; }
  try { v6 = await resolve6(site); } catch { /* an IPv6 record is optional */ }
  if (v4.length === 0 && v6.length === 0) {
    return [{ level: "fail", key: "DNS", text: `${site} has no address record yet. Add an A record pointing at your server, or the HTTPS certificate cannot be issued.` }];
  }
  if (!expectedIp) return [{ level: "pass", key: "DNS", text: `${site} points at ${[...v4, ...v6].join(", ")} (pass --ip <server address> to check it is your server)` }];
  if (v4.includes(expectedIp)) return [{ level: "pass", key: "DNS", text: `${site} points at ${expectedIp}` }];
  return [{ level: "fail", key: "DNS", text: `${site} points at ${[...v4, ...v6].join(", ")}, not ${expectedIp}. If that is Cloudflare's address, switch the record to "DNS only" (grey cloud) until the certificate is issued.` }];
}

// ---- command line ----

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const file = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--ip") ?? "deploy/.env";

  let text;
  try {
    text = readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch (e) {
    console.error(`Cannot read ${file}: ${e.code === "ENOENT" ? "no such file. Create it from deploy/.env.example first." : e.message}`);
    process.exit(2);
  }

  const { values, problems } = parseEnv(text);
  const items = [...problems.map((p) => ({ level: "fail", key: "file", text: p })), ...evaluateEnv(values), ...evaluateKeys(values)];

  // A secrets file readable by other users is a problem on a Linux server (not checkable on Windows).
  if (process.platform !== "win32") {
    const mode = statSync(file).mode & 0o077;
    if (mode !== 0) items.push({ level: "warn", key: "file", text: `is readable by other users. Run: chmod 600 ${file}` });
  }
  if (!flag("--skip-dns") && values.SITE_ADDRESS) items.push(...(await checkDns(values.SITE_ADDRESS.toLowerCase(), value("--ip"))));

  const order = { fail: 0, warn: 1, pass: 2 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  for (const { level, key, text } of items) console.log(`  ${level.toUpperCase().padEnd(4)}  ${key}: ${text}`);
  const fails = items.filter((i) => i.level === "fail").length;
  const warns = items.filter((i) => i.level === "warn").length;
  console.log(fails ? `\n${fails} problem(s) to fix before deploying (${warns} warning(s)).` : `\nReady to deploy${warns ? ` (${warns} warning(s) worth reading)` : ""}.`);
  process.exit(fails ? 1 : 0);
}
