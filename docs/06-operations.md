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

Pick whichever matches where the site runs.

**GitHub Actions** (already in the repository: `.github/workflows/maintenance.yml`). Add two
repository secrets, **`MAINTENANCE_URL`** (the site's public address) and **`CRON_SECRET`**. It runs at
17 minutes past every hour and can be started by hand from the Actions tab (*Run workflow*) to test the
setup. Until `MAINTENANCE_URL` is set, runs finish with a warning ("maintenance was skipped") instead of
failing; set it as soon as the site is deployed, and check the first run shows the `Done:` line, not the
warning. Limits: GitHub can start scheduled runs several minutes late, and pauses schedules in a
repository with no activity for 60 days. A failed run emails the people watching the repository.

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
GitHub emails watchers of the repository; systemd shows failed units; Kubernetes keeps failed Jobs; cloud
schedulers can alert on failures. Also decide what happens if runs simply stop (a paused GitHub
schedule, a deleted timer): a weekly look at the logs, or a heartbeat monitor, catches that.
