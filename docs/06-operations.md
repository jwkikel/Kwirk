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
MAIL_FROM=Kwirk <no-reply@your-domain.com>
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

### A contact address that receives mail

Everything above is about **sending**. The guidelines and privacy pages tell people to write to
`CONTACT_EMAIL` (copyright notices, privacy requests, appeals), and the DMARC record asks for reports at its
`rua` address. Both need mail to **arrive**, which a sending provider does not do. Without an `MX` record for
your domain, mail to `contact@your-domain` bounces, and a copyright notice you never saw is a real problem.

The simplest options, cheapest first:

- **Forwarding aliases** (free at many registrars and DNS hosts, for example Cloudflare Email Routing, or a
  forwarding service such as ImprovMX): `contact@your-domain` and `dmarc@your-domain` simply forward to your
  own inbox. It adds `MX` records for the domain, and needs no extra mailbox.
- **A real mailbox** (Fastmail, Proton, Zoho, Google Workspace and similar): worth it if you want to *reply from*
  the address, or someone else will read it.

Whichever you choose:

1. Use the provider's `MX` records, and keep the sending provider's SPF `include:` as well. SPF may list both
   (still one record, one `v=spf1`).
2. Set `CONTACT_EMAIL` in `.env`, and use another alias for DMARC reports (for example `dmarc@your-domain`) in the
   `rua=mailto:` part of the DMARC record.
3. Send yourself a test message from an outside account (a personal webmail address) to each alias and check it arrives.
4. Check the inbox regularly: the policies promise a human reads it. A forwarding alias that lands in a mailbox
   you never open is worse than none.

`npm run mail:check` reports "MX record found" once this is in place.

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
SMTP_URL='smtps://...' MAIL_FROM='Kwirk <no-reply@your-domain.com>' npm run mail:test -- you@your-inbox.com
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

## Backups

### What needs a backup

| Data | Backed up? | Why |
|---|---|---|
| **Postgres** | **Yes, essential** | Accounts, projects, submissions, comments, likes, reports, the moderation log. Losing it loses the site. |
| **Image files** (S3 bucket, or the local `IMAGE_STORAGE_DIR`) | **Yes, essential** | The database only holds a row per image. Without the file the row is a broken picture. |
| **Configuration and secrets** (`DATABASE_URL`, `SMTP_URL`, `S3_*`, `CRON_SECRET`, `OPENAI_API_KEY`) | Yes, in a secrets manager | They are not in the database. Without them a restored site can't start or send mail. |
| Redis | No | Only rate-limit counters. An empty Redis is a normal state. |
| Code and migrations | Already in git | |

Decide two numbers and write them down. **How much recent work may be lost** (the recovery point objective): for
this site, a day is a reasonable start; minutes needs point-in-time recovery. **How long a restore may take**
(the recovery time objective): you only learn this by doing a restore drill (below).

### Postgres

**Managed Postgres** (Azure Database for PostgreSQL, Amazon RDS, Google Cloud SQL, and similar): turn on
**automated backups with point-in-time recovery**, keep them 7 to 35 days, and make them geo-redundant or
cross-region if the platform offers it. This is the easiest way to a recovery point of minutes. A backup you
have never restored is a guess, so do the drill below at least once before launch.

**Self-managed Postgres**: a nightly `pg_dump` copied off the machine, encrypted:

```bash
# Nightly, e.g. 02:30. Custom format is compressed and lets pg_restore pick what to restore.
pg_dump --format=custom --no-owner "$DATABASE_URL" --file="megaflair-$(date +%F).dump"
# Encrypt and ship it somewhere other than the database server (a different account or region):
age -r "$BACKUP_PUBLIC_KEY" -o "megaflair-$(date +%F).dump.age" "megaflair-$(date +%F).dump" && rm "megaflair-$(date +%F).dump"
aws s3 cp "megaflair-$(date +%F).dump.age" "s3://your-backup-bucket/postgres/"
```

No `pg_dump` installed? Run it from the Postgres image instead:
`docker run --rm -e PGPASSWORD=... postgres:16 pg_dump -h HOST -U USER --format=custom --no-owner DBNAME > file.dump`.
Keep, for example, 14 dailies and 8 weeklies, and set a **bucket lifecycle rule** that deletes older ones, so
retention is enforced rather than remembered. For a recovery point under a day, add continuous WAL archiving
with a tool such as pgBackRest or WAL-G.

Guard the backups like the database: they hold every email address and password hash. Encrypt them, restrict
who can read the bucket, and never put a dump in the repository or a chat.

### Image files

- **S3-compatible bucket:** switch on **versioning** so a deleted or overwritten image can be recovered, add a
  lifecycle rule that expires old versions after a set number of days, and copy the bucket to a second
  bucket or account (the provider's replication or backup service, or `rclone sync`). Keep the bucket private.
- **Local disk:** snapshot the volume, or run a nightly `restic`/`rsync` to another machine. Local disk is
  fine for one server, but it is the weaker option: the images live and die with that machine.
- **Keep them in step with the database.** A database restored to 02:30 needs the files that existed at
  02:30 *or later*. Files newer than the database are harmless: nothing points at them, so they are never
  served (they only take space, and the maintenance job does not remove files that have no database row).
  Files older than the database leave broken images. `npm run backup:verify -- --files` checks this.

### Backups and people who deleted their account

Deleting an account erases the person's data at once, but a backup taken before that still contains it. Two
consequences to plan for:

1. **Retention is a promise.** The [privacy policy](../src/app/privacy/page.tsx) says copies leave backups
   "when those backups expire". Make that true and state the number there (for example "within 35 days"):
   the longest backup retention, plus versioned image files, must not exceed what the policy says.
2. **A restore brings deleted people back.** After restoring, anyone who deleted their account since that
   backup is back with their data. Keep a record of deletions outside the database (support tickets, or
   an exported list of deleted account ids taken just before any restore) and **delete them again after a
   restore**, before the site is reopened.

### Restore drill

Do this before launch, then every quarter and after any major change. Write down how long it took: that is
your recovery time. Use a scratch database. Never restore over production to "test".

```bash
# 1. Restore the backup into a new, empty database (with the Postgres client tools, or run them from
#    the postgres:16 image if they aren't installed).
createdb -h HOST -U USER megaflair_drill
pg_restore -h HOST -U USER -d megaflair_drill --no-owner megaflair-2026-12-02.dump

# 2. If the backup is older than the code you're running, bring its schema up to date.
DATABASE_URL=postgres://USER:PASS@HOST/megaflair_drill npm run db:deploy

# 3. Check it: migrations, tables, data sanity, how recent it is, and that the image files exist.
RESTORE_DATABASE_URL=postgres://USER:PASS@HOST/megaflair_drill \
  IMAGE_STORAGE=s3 S3_BUCKET=restored-bucket S3_ACCESS_KEY=... S3_SECRET_KEY=... \
  npm run backup:verify -- --files --max-age-hours 36
```

`backup:verify` prints `PASS`, `WARN` or `FAIL` and exits 1 on failure. It checks that every migration is applied
and all tables exist, that the data isn't empty or inconsistent, how old the newest record is (with
`--max-age-hours`, a stale backup fails), and, with `--files`, that image files exist for a sample of stored
images (the newest ones plus a random spread). It reads `RESTORE_DATABASE_URL` only, never `DATABASE_URL`, so it
can't be pointed at production by accident. After it passes, start the app against the scratch database, sign
in, open the gallery, check an image loads, then drop the scratch database.

### If you really have to restore

1. Stop the app (or put a maintenance page in front), so nothing writes during the restore.
2. Restore the database into a **new** database or server and the image files into the bucket or volume the app
   will use (steps 1 to 3 of the drill, using the real names).
3. Run `npm run backup:verify -- --files`; fix anything that fails.
4. Re-delete accounts that were deleted after the backup (see above).
5. Point the app at the restored database, start it, and check `/api/v1/health` and a normal sign-in.
6. Run the maintenance job once, and tell users if recent work was lost.

## Monitoring

Three questions, in order of urgency: **is the site up, is it healthy, and is the housekeeping running?**

### 1. Is it up: an outside probe

Use an uptime monitor that is **not on the same infrastructure** as the site (a hosted service such as
UptimeRobot, Better Stack or Pingdom, or your cloud's own synthetic checks from another region). Probe every
minute and alert after 2 to 3 failures:

- `GET /api/v1/health`: answers `200 {"ok":true}` only when the database responds (within 3 seconds), else `503`.
  It deliberately ignores Redis, S3 and mail, so a problem there doesn't take the whole site out of rotation.
  Use it as the **load balancer and orchestrator readiness check** too (the Docker image already has one).
- `GET /gallery`: renders a real page from the database, so it catches what the health check can't.
- Also watch the **TLS certificate expiry** and the **domain expiry**; both fail silently and completely.

### 2. Is it healthy: logs with alerts

The server writes **one JSON object per line**, which every log platform can filter:

```json
{"time":"2026-12-02T19:08:35.982Z","level":"error","event":"request_error","method":"GET","path":"/gallery/…","route":"/gallery/[id]","error":{"name":"Error","message":"…","code":"ECONNREFUSED"}}
```

Send the container's stdout and stderr to a log platform (CloudWatch, Azure Monitor, Loki, Datadog, or whatever
you use), keep them for a limited time (30 days is typical), and make alert rules from these events:

| `event` | Means | Alert |
|---|---|---|
| `request_error` | A page or route threw an error nobody handled. | Page when the rate rises (for example more than 5 in 5 minutes). |
| `api_error` | An API route failed unexpectedly (a 500). | Same as `request_error`. |
| `health_check_failed` | The database didn't answer the health check. | Page. |
| `maintenance_failed` | The hourly cleanup threw an error. | Same day. |
| `mail_failed` | The mail server refused or couldn't be reached (the log carries only the error and SMTP codes, never the address). New accounts can't verify while this happens. | Same day; page if repeated. |
| `image_scanner_failed` | The content scanner errored, so uploads are refused. | Same day. |
| `redis_unavailable` | Rate limits fell back to per server (at most once a minute). | Same day. |

Two things to know about these logs. Query strings, headers and bodies are never recorded, and database
error messages are cut to their first line, because the rest can include email addresses and hashes. But
**Next.js also prints its own raw error text to the log**, and that text can include the full message. Treat
log access as sensitive: restrict who can read them, and don't send them to third parties without checking.

### 3. Is the housekeeping running: a heartbeat

A failed maintenance run is easy to notice. A scheduler that **stopped running** is not. Create a heartbeat
check in a monitor such as Healthchecks.io, Better Stack or Cronitor, with an expected period of 1 hour and a
grace of 30 minutes, and give its ping URL to the job:

```bash
MAINTENANCE_HEARTBEAT_URL='https://hc-ping.example/your-uuid' CRON_SECRET=... MAINTENANCE_URL=https://your.site npm run maintenance
```

The script pings that URL **only after a successful run**, so a missing ping means "not working", whatever the
reason, and the monitor alerts you. (The same idea works for the backup job: ping after a successful upload.)

### 4. Infrastructure and the business

| Watch | Alert when | Why |
|---|---|---|
| Postgres: disk, connections, CPU, replication or backup status | Disk above 80%, backup failed | A full disk stops the database accepting writes, and with it the whole site. |
| Backups themselves | Last successful backup older than 26 hours; **drill not done in 90 days** | An unmonitored backup job fails silently. |
| Containers | Restarts, memory near the limit | Image processing (`sharp`) uses memory in bursts; set a memory limit and watch it. |
| Local image disk (if not S3) | Above 80% | Uploads fail when it fills. |
| Mail provider | Bounce above a few percent, any complaint spike | See *Email deliverability*. A paused account stops sign-ups. |
| Moderation queue | Oldest pending submission older than 3 days | People are waiting. SQL below. |
| Open reports | Older than a day | Reports about harmful content should be seen quickly. |
| Dependency vulnerabilities | New advisories | GitHub Actions is off for this repository, so run `npm audit --omit=dev` yourself every week or in the CI you do have. |

```sql
-- Hours the oldest pending submission has been waiting
select coalesce(extract(epoch from now() - min(submitted_at)) / 3600, 0)::int as hours
from submissions where status = 'pending';

-- Open reports, and how long the oldest has been open
select count(*) as open, coalesce(extract(epoch from now() - min(created_at)) / 3600, 0)::int as oldest_hours
from reports where status = 'open';
```

### 5. Who gets told

An alert nobody sees is the same as no alert. Decide who receives each kind, and at what hour:

- **Wake someone:** the site is down; the database is down; error rate spiking; backups failing.
- **Same working day:** mail failures, scanner failures, Redis down, maintenance failing, heartbeat missed,
  disk above 80%.
- **Weekly review:** moderation queue age, bounce and complaint rates, dependency advisories, the audit log.

### Launch checklist

- [ ] Postgres backups on (PITR if managed; nightly encrypted off-site dump if not), retention set by a lifecycle rule.
- [ ] Image bucket versioned and copied elsewhere (or the volume snapshotted).
- [ ] Secrets stored in a secrets manager, not only on the server.
- [ ] A restore drill done, `npm run backup:verify -- --files` passing, and the time it took written down.
- [ ] Backup retention matches what the privacy policy says; a process exists to re-delete deleted accounts after a restore.
- [ ] Outside uptime probe on `/api/v1/health` and `/gallery`; certificate and domain expiry watched.
- [ ] Logs shipped, access restricted, retention set, alerts on `request_error`, `api_error`, `health_check_failed`.
- [ ] Heartbeat monitor for the maintenance job (and the backup job).
- [ ] Disk, memory and database capacity alerts.
- [ ] Alert recipients and hours agreed, and one test alert sent end to end.
