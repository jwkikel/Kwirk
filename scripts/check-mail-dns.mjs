// Checks the DNS records that decide whether mail from your domain reaches inboxes: SPF, DKIM,
// DMARC, and that the domain can receive mail. Read-only: it only looks records up.
//
//   node scripts/check-mail-dns.mjs                      domain taken from MAIL_FROM
//   node scripts/check-mail-dns.mjs flair.example.com --selector s1,s2
//
// DKIM selectors are chosen by your mail provider (it shows them when you add the domain). Without
// --selector, DKIM can only be reported as "not checked". Exit code 1 if any check FAILS; warnings
// do not change it.

import { resolveMx, resolveTxt, resolve4, resolve6 } from "node:dns/promises";
import { pathToFileURL } from "node:url";

// ---- analysis: pure functions over record text, so they are unit tested without a network ----

/** `records` are TXT strings (already joined). Returns [{ level: "pass"|"warn"|"fail", text }]. */
export function analyzeSpf(records) {
  const spf = records.filter((r) => /^v=spf1(\s|$)/i.test(r.trim()));
  if (spf.length === 0) return [{ level: "fail", text: "No SPF record. Add a TXT record starting v=spf1 that includes your mail provider." }];
  if (spf.length > 1) return [{ level: "fail", text: `${spf.length} SPF records. Only one is allowed; merge them into one (receivers treat several as an error).` }];

  const terms = spf[0].trim().split(/\s+/).slice(1);
  const out = [];
  const all = terms.find((t) => /^[+\-~?]?all$/i.test(t));
  if (!all) out.push({ level: "warn", text: "SPF has no 'all' term, so it doesn't say what to do with other senders. End it with ~all (or -all)." });
  else if (/^-all$/i.test(all)) out.push({ level: "pass", text: "SPF ends with -all (reject everything not listed)." });
  else if (/^~all$/i.test(all)) out.push({ level: "pass", text: "SPF ends with ~all (soft fail), which is fine, and works well with DMARC." });
  else out.push({ level: "fail", text: `SPF ends with ${all}, which lets anyone send as you. Use ~all or -all.` });

  // Each of these costs a DNS lookup, and the limit is 10 in total (nested includes count too, which
  // this script can't see, so the real total can be higher than this count).
  const lookups = terms.filter((t) => /^[+\-~?]?(include:|a(:|\/|$)|mx(:|\/|$)|ptr|exists:)|^redirect=/i.test(t)).length;
  if (lookups > 10) out.push({ level: "fail", text: `SPF needs at least ${lookups} DNS lookups; the limit is 10, beyond which it fails.` });
  else if (lookups >= 8) out.push({ level: "warn", text: `SPF uses ${lookups} DNS lookups before counting nested includes; the limit is 10.` });
  if (terms.some((t) => /^[+\-~?]?ptr/i.test(t))) out.push({ level: "warn", text: "SPF uses 'ptr', which is slow and discouraged. Remove it." });
  if (!terms.some((t) => /^[+\-~?]?(include:|a(:|\/|$)|mx(:|\/|$)|ip4:|ip6:|redirect=)/i.test(t))) {
    out.push({ level: "warn", text: "SPF doesn't authorise any sender (no include:, ip4:, a or mx). Add your mail provider's include:." });
  }
  return out;
}

/** `records` are the TXT strings at _dmarc.<domain>. */
export function analyzeDmarc(records) {
  const found = records.filter((r) => /^v=DMARC1\s*;?/i.test(r.trim()));
  if (found.length === 0) return [{ level: "fail", text: "No DMARC record. Add a TXT record at _dmarc.<domain>, starting with v=DMARC1; p=none; rua=mailto:you@your-domain." }];
  if (found.length > 1) return [{ level: "fail", text: `${found.length} DMARC records. Only one is allowed.` }];

  const tags = Object.fromEntries(
    found[0]
      .split(";")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const i = p.indexOf("=");
        return i < 0 ? [p.toLowerCase(), ""] : [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1).trim()];
      }),
  );
  const out = [];
  const policy = (tags.p ?? "").toLowerCase();
  if (policy === "reject") out.push({ level: "pass", text: "DMARC policy is reject: unauthenticated mail is refused. This is the strongest setting." });
  else if (policy === "quarantine") out.push({ level: "pass", text: "DMARC policy is quarantine: unauthenticated mail goes to spam." });
  else if (policy === "none") out.push({ level: "warn", text: "DMARC policy is none: it reports but doesn't protect. Right for the first weeks; move to quarantine, then reject, once the reports look clean." });
  else out.push({ level: "fail", text: "DMARC record has no valid p= policy (none, quarantine or reject)." });

  if (!tags.rua) out.push({ level: "warn", text: "DMARC has no rua= address, so you will get no reports on who is sending as your domain." });
  if (tags.pct && Number(tags.pct) < 100) out.push({ level: "warn", text: `DMARC applies to only ${tags.pct}% of mail (pct=${tags.pct}).` });
  return out;
}

/** `records` are the TXT strings at <selector>._domainkey.<domain>. */
export function analyzeDkim(selector, records) {
  const label = `DKIM ${selector}`;
  const rec = records.find((r) => /(^|;)\s*p\s*=/i.test(r));
  if (!rec) return [{ level: "fail", text: `${label}: no key published at ${selector}._domainkey. Copy the record your provider shows for this domain.` }];
  const tags = Object.fromEntries(
    rec
      .split(";")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => [p.slice(0, p.indexOf("=")).trim().toLowerCase(), p.slice(p.indexOf("=") + 1).replace(/\s+/g, "")]),
  );
  if (!tags.p) return [{ level: "fail", text: `${label}: the key is empty, which means it has been revoked.` }];
  if (tags.v && tags.v.toUpperCase() !== "DKIM1") return [{ level: "fail", text: `${label}: unknown version v=${tags.v}.` }];
  if ((tags.k ?? "rsa").toLowerCase() === "ed25519") return [{ level: "pass", text: `${label}: ed25519 key published.` }];

  const bytes = Buffer.from(tags.p, "base64").length; // DER length: about 162 for RSA-1024, 294 for RSA-2048
  if (bytes >= 270) return [{ level: "pass", text: `${label}: 2048-bit key published.` }];
  if (bytes >= 150) return [{ level: "warn", text: `${label}: 1024-bit key. It works, but use 2048-bit if your provider offers it.` }];
  return [{ level: "fail", text: `${label}: key is too short to be trusted.` }];
}

/** The address inside `Name <addr@host>` (or a bare address), or null. */
export function senderDomain(mailFrom) {
  const m = /<([^<>\s]+@([^<>\s@]+))>\s*$/.exec(mailFrom ?? "") ?? /^([^\s<>@]+@([^\s<>@]+))$/.exec((mailFrom ?? "").trim());
  return m ? m[2].toLowerCase() : null;
}

// ---- lookups ----

const txt = async (name) => {
  try {
    return (await resolveTxt(name)).map((chunks) => chunks.join(""));
  } catch (e) {
    if (["ENODATA", "ENOTFOUND", "NXDOMAIN"].includes(e.code)) return [];
    throw e;
  }
};
const exists = async (fn) => {
  try {
    return (await fn()).length > 0;
  } catch (e) {
    if (["ENODATA", "ENOTFOUND", "NXDOMAIN"].includes(e.code)) return false;
    throw e;
  }
};

const ICON = { pass: "PASS", warn: "WARN", fail: "FAIL" };

export async function checkDomain(domain, selectors = []) {
  const results = [];
  const add = (heading, items) => results.push({ heading, items });

  add(`SPF (${domain})`, analyzeSpf(await txt(domain)));

  let dmarc = await txt(`_dmarc.${domain}`);
  let dmarcFrom = domain;
  const labels = domain.split(".");
  if (!dmarc.some((r) => /^v=DMARC1/i.test(r.trim())) && labels.length > 2) {
    // No policy on the subdomain itself: receivers fall back to the organisational domain's.
    const parent = labels.slice(1).join(".");
    const inherited = await txt(`_dmarc.${parent}`);
    if (inherited.some((r) => /^v=DMARC1/i.test(r.trim()))) {
      dmarc = inherited;
      dmarcFrom = parent;
    }
  }
  const dmarcItems = analyzeDmarc(dmarc);
  if (dmarcFrom !== domain) dmarcItems.unshift({ level: "pass", text: `Using the policy inherited from ${dmarcFrom}.` });
  add(`DMARC (_dmarc.${dmarcFrom})`, dmarcItems);

  if (selectors.length === 0) {
    add("DKIM", [{ level: "warn", text: "Not checked: pass your provider's selector(s) with --selector s1,s2." }]);
  }
  for (const s of selectors) add(`DKIM (${s}._domainkey.${domain})`, analyzeDkim(s, await txt(`${s}._domainkey.${domain}`)));

  const mx = await exists(() => resolveMx(domain));
  const addr = mx || (await exists(() => resolve4(domain))) || (await exists(() => resolve6(domain)));
  add("Domain can receive mail", [
    mx
      ? { level: "pass", text: "MX record found, so replies and bounces have somewhere to go." }
      : addr
        ? { level: "warn", text: "No MX record (the domain's address record would be used). Add an MX so replies and bounce notices can be delivered." }
        : { level: "fail", text: "The domain has neither MX nor address records." },
  ]);
  return results;
}

// ---- command line ----

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const si = args.indexOf("--selector");
  const selectors = si >= 0 ? (args[si + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean) : [];
  const positional = args.filter((a, i) => !a.startsWith("--") && !(si >= 0 && i === si + 1));
  const domain = (positional[0] ?? senderDomain(process.env.MAIL_FROM))?.toLowerCase();
  if (!domain) {
    console.error("Give the sending domain (node scripts/check-mail-dns.mjs your-domain.com) or set MAIL_FROM.");
    process.exit(2);
  }

  let failed = false;
  try {
    for (const { heading, items } of await checkDomain(domain, selectors)) {
      console.log(`\n${heading}`);
      for (const { level, text } of items) {
        if (level === "fail") failed = true;
        console.log(`  ${ICON[level]}  ${text}`);
      }
    }
  } catch (e) {
    console.error(`\nDNS lookup failed: ${e.message}`);
    process.exit(2);
  }
  console.log(failed ? "\nSome checks failed." : "\nNo failures. Warnings are worth a look but won't stop delivery by themselves.");
  process.exit(failed ? 1 : 0);
}
