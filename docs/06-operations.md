# Operations

What whoever runs the site has to set up and keep running. Open launch items are tracked in
[05](05-decisions-and-open-questions.md) (questions 39 to 46).

## Scheduled maintenance

The site cleans up after itself, but only when something asks it to. A scheduler must call the
maintenance endpoint **about once an hour**. Each run:

- deletes uploads that were never attached to anything (older than a day);
- deletes expired sessions, and used or expired password-reset and email-verification links;
- erases content still owned by deleted accounts (a safety net for a request that was running when
  someone deleted their account).

Nothing breaks if a run is late or missed, and a missed hour is made up by the next run. If it is
never scheduled, orphaned files and expired rows pile up, and the server says so in its log at
startup (`CRON_SECRET is not set`).

### 1. Give the server a secret

Set `CRON_SECRET` on the **server** to a random string of at least 24 characters. Without it (or with
a shorter one) the endpoint does not exist and answers 404, so it cannot be left open by accident.

```bash
# Any OS with Node installed: a 48-character secret from the system's cryptographic random source
node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"

# Linux/macOS alternative
openssl rand -base64 36
```

Don't use `Get-Random` or similar general-purpose random functions for this: they are not meant for secrets.

Store it in your secrets manager and give the **same value** to the scheduler. Rotating it means
changing both; until they match, runs fail with 401 (the script says so).

### 2. Call the endpoint hourly

Every option below does the same thing: `POST /api/v1/internal/maintenance` with the header
`Authorization: Bearer <secret>`. The repository ships `scripts/run-maintenance.mjs`, a dependency-free
Node script that adds retries, clear error messages and a useful exit code (0 = ran, or another run was
already in progress; 1 = failed). It reads `MAINTENANCE_URL` (or `APP_URL`) and `CRON_SECRET`.

Pick whichever matches where the site runs. (A GitHub Actions schedule would also work, but it isn't
shipped: this project's GitHub account has Actions disabled by policy. Where Actions is allowed, a workflow
that runs `node scripts/run-maintenance.mjs` hourly with `MAINTENANCE_URL` and `CRON_SECRET` as repository
secrets is enough.)

**cron on a Linux server**

```cron
17 * * * * CRON_SECRET='...' MAINTENANCE_URL='https://your.site' /usr/bin/node /srv/megaflair/scripts/run-maintenance.mjs >> /var/log/megaflair-maintenance.log 2>&1
```

Or without the script: `curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://your.site/api/v1/internal/maintenance`.

**systemd timer** (better than cron when you want failures visible in `systemctl --failed`)

```ini
# /etc/systemd/system/megaflair-maintenance.service
[Service]
Type=oneshot
EnvironmentFile=/etc/megaflair/maintenance.env   # MAINTENANCE_URL=... and CRON_SECRET=...
ExecStart=/usr/bin/node /srv/megaflair/scripts/run-maintenance.mjs

# /etc/systemd/system/megaflair-maintenance.timer
[Timer]
OnCalendar=hourly
RandomizedDelaySec=300
Persistent=true
[Install]
WantedBy=timers.target
```

Then `systemctl enable --now megaflair-maintenance.timer`.

**Kubernetes CronJob** (uses the production image, which already contains the script)

```yaml
apiVersion: batch/v1
kind: CronJob
metadata: { name: megaflair-maintenance }
spec:
  schedule: "17 * * * *"
  concurrencyPolicy: Forbid
  successfulJobsHistoryLimit: 1
  failedJobsHistoryLimit: 3
  jobTemplate:
    spec:
      backoffLimit: 1
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: maintenance
              image: your-registry/megaflair:TAG
              command: ["node", "scripts/run-maintenance.mjs"]
              env:
                - { name: MAINTENANCE_URL, value: "http://megaflair.default.svc" }  # in-cluster address is fine
                - name: CRON_SECRET
                  valueFrom: { secretKeyRef: { name: megaflair, key: cron-secret } }
```

**A platform scheduler** (Render cron job, Fly.io scheduled machine, Google Cloud Scheduler, AWS
EventBridge Scheduler, Azure Logic Apps, and similar): make an hourly HTTP `POST` to
`https://your.site/api/v1/internal/maintenance` with the `Authorization: Bearer <secret>` header, or run
`node scripts/run-maintenance.mjs` as a scheduled job of the production image. Set the platform's
retry to a small number and have it alert on failure.

### 3. Check that it works

Run it once by hand and read the output:

```bash
CRON_SECRET='...' MAINTENANCE_URL='https://your.site' npm run maintenance
# [maintenance] Done: {"skipped":false,"erasedLeftovers":0,"orphanImages":0,"expiredSessions":3,"spentTokens":1}
```

| Message | Meaning |
|---|---|
| `Done: {...}` | It ran. The numbers are what was cleaned up. |
| `Another run is already in progress` | Fine: a database lock stops overlapping runs. |
| `404: the server has no CRON_SECRET ...` | The server's `CRON_SECRET` is missing or under 24 characters, or the address is wrong. |
| `401: CRON_SECRET does not match` | The scheduler's secret differs from the server's. |
| `Failed after 3 attempts (...)` | The site was unreachable or erroring. Look at the server log (`Maintenance failed`). |

Transient network errors and 5xx answers are retried (after 5 and 10 seconds). Wrong-secret and missing
endpoint answers are not, because they will not fix themselves.

### Behind a proxy or firewall

The endpoint is a normal route of the site, so it must be reachable by the scheduler. If your proxy
restricts paths, allow `POST /api/v1/internal/maintenance` from the scheduler's address. It is safe to
expose publicly (a secret is required and compared in constant time), but it is also rate-limit-free,
so a firewall rule limiting it to the scheduler is a sensible extra.

### Alerting

A scheduler that nobody watches only helps until it breaks. Make sure a **failed run reaches a person**:
systemd shows failed units; Kubernetes keeps failed Jobs; cloud schedulers can alert on failures. Also
decide what happens if runs simply stop (a deleted timer, a paused schedule): a weekly look at the logs, or
a heartbeat monitor, catches that.

## Email deliverability

The site sends two kinds of email, both only when a person asks for them: the **confirm your email** link
(sign-up, changing address, and the banner's "send it again") and the **password reset** link. They are
plain text with a single link, carry no tracking and no marketing. If these land in spam, people can't verify
or recover accounts and the site looks broken, so authenticate the sending domain before launch.

You need four things: a mail provider, three DNS records (SPF, DKIM, DMARC), a plan for bounces, and a test.
The DNS changes belong to whoever manages your domain, which may be a different team than yours, so ask early.

### 1. Choose a provider and a sender address

Any SMTP service works (Amazon SES, Postmark, Resend, SendGrid, Mailgun, or your organisation's approved
relay). A transactional provider is the right kind: it keeps your sending reputation separate from staff mail.
Set both of these on the server:

```
SMTP_URL=smtps://username:password@smtp.provider.example:465
MAIL_FROM=MegaFlair <no-reply@your-domain.com>
```

Use an address on a domain **you control and can edit DNS for**, ideally the same domain as the site (the link
in the email points at `APP_URL`; a sender and link on the same domain look more trustworthy). A subdomain such
as `mail.your-domain.com` keeps this mail's reputation apart from your other mail. The server refuses to start
in production if `MAIL_FROM` has no real domain (for example `localhost`), because receivers reject that.

### 2. Add the three DNS records

Your provider shows the exact values when you add the domain to it. In all cases, put them in the DNS zone
of the domain in `MAIL_FROM`.

| Record | What it does | What to add |
|---|---|---|
| **SPF** | Lists who may send as your domain | One `TXT` record on the domain: `v=spf1 include:<provider's include> ~all`. **Only one SPF record may exist**; if there is already one, add the provider's `include:` to it instead of creating a second. Keep it under 10 DNS lookups. |
| **DKIM** | Signs each message so it can't be forged or altered | The records the provider gives you, usually two or three `CNAME`s (or one `TXT`) at `<selector>._domainkey.your-domain.com`. Choose 2048-bit keys if offered. Note the **selector** names; you need them for the check below. |
| **DMARC** | Tells receivers what to do when SPF and DKIM fail, and reports abuse | `TXT` at `_dmarc.your-domain.com`: `v=DMARC1; p=none; rua=mailto:dmarc-reports@your-domain.com`. |

Also set up the provider's **custom return-path / MAIL FROM domain** if it offers one (a `CNAME` or `MX` on a
subdomain such as `bounce.your-domain.com`). Without it, SPF passes for the provider's domain instead of
yours, and DMARC can't count it. DKIM alone is enough for DMARC to pass, but having both is more robust.

**DMARC rollout.** Start with `p=none` (watch only). After two to four weeks of reports with nothing
legitimate failing, move to `p=quarantine`, then `p=reject`. Don't start at `reject`: a forgotten sender
(a support tool, a newsletter service) would be silently blocked. The `rua` address receives daily XML
reports; a free DMARC report viewer makes them readable.

### 3. Check the records

```bash
npm run mail:check -- your-domain.com --selector s1,s2
# or, if MAIL_FROM is set in the environment, the domain is taken from it:
npm run mail:check -- --selector s1,s2
```

It looks up SPF, DMARC, each DKIM selector and the domain's MX record, and prints `PASS`, `WARN` or `FAIL`
with what to fix. It exits 1 if anything fails (warnings don't). It only reads DNS. New records can take
from minutes to a day to appear; run it again before assuming something is wrong.

### 4. Send a real test message

```bash
SMTP_URL='smtps://...' MAIL_FROM='MegaFlair <no-reply@your-domain.com>' npm run mail:test -- you@your-inbox.com
```

Run it from the production image if you can (`node scripts/send-test-mail.mjs ...`), since that is where
the mail really comes from. Then, in the inbox:

- It should arrive in the **inbox**, not spam.
- In Gmail, open the message, then the three dots, then **Show original**. It should say **SPF: PASS**,
  **DKIM: PASS** and **DMARC: PASS**. Outlook and others show the same in the message headers
  (`Authentication-Results`).
- Try a second provider (Outlook.com or a company mailbox), since they filter differently.
- Then do the real flow once: register a new account and press the confirmation link.

### 5. Bounces and complaints

The application does **not** read bounce or complaint notices. What protects you is the provider:

- Turn on its **automatic suppression list**, so an address that bounced (a typo at sign-up) or complained is
  never mailed again. Most providers do this by default; check it.
- Watch its **bounce and complaint rates** in the provider dashboard and set an alert. Providers warn
  about, then pause, accounts whose bounce rate climbs above a few percent or whose complaint rate passes
  about 0.1% (check your provider's exact limits), and a paused account stops all sign-up mail at once.
- The site limits how much mail one person can trigger: verification mails are limited to 5 an hour per
  account, password-reset requests to 5 an hour per client address, and sign-ups to 10 an hour per client
  address. These stop a single script from flooding the provider. They don't limit how many reset mails one
  *target* mailbox receives from many different client addresses; a per-target-address limit would close
  that gap if it ever shows up as complaints.

Building bounce handling into the app (a provider webhook that marks addresses undeliverable) is possible
later; it only matters once volume is high enough that the provider's suppression isn't enough.

### 6. Checklist before launch

- [ ] `SMTP_URL` and `MAIL_FROM` set on the server, with `MAIL_FROM` on your own domain.
- [ ] SPF: exactly one record, includes the provider, ends `~all` or `-all`.
- [ ] DKIM: provider's records published, 2048-bit if available.
- [ ] DMARC published (`p=none` to start) with a `rua` address someone reads.
- [ ] `npm run mail:check` shows no FAIL.
- [ ] Test message in the inbox with SPF, DKIM and DMARC all PASS, on two different providers.
- [ ] Provider suppression list on; bounce and complaint alerts set.
- [ ] A calendar reminder to tighten DMARC from `none` to `quarantine`, then `reject`.
