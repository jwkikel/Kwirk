# Deploying Kwirk on one small server

A step-by-step guide for putting a pilot of Kwirk on the internet with as few moving parts as possible:
**one small Linux server running everything in Docker Compose.** It suits low traffic and a single person
looking after it. The pieces of work behind it are in [06](06-operations.md) (email, backups, monitoring);
this guide ties them together in the order you do them.

## What you are building

```
 browser ──https──▶  Caddy  ──▶  app (Next.js) ──▶  Postgres
                    (TLS, auto    │   │
                  certificates)   │   └─ image files (a Docker volume)
                                  │
              maintenance job ────┘   (hourly, runs inside the stack)
              backup job: database + images ──▶ encrypted copy in a bucket elsewhere (daily)
```

Six containers, all defined in [`deploy/docker-compose.yml`](../deploy/docker-compose.yml): **caddy** (HTTPS and
certificates), **app**, **migrate** (applies database changes, then exits), **db** (Postgres 16),
**maintenance** (hourly cleanup) and **backup** (daily encrypted backup). Only Caddy is reachable from the
internet; the database and the app are not.

I ran this exact stack on a development machine before writing this guide: it built, started, served the site
over HTTPS, accepted a sign-up and an upload, survived a stop and start, and a backup was restored into a
scratch database and checked with `npm run backup:verify`. What I could **not** run is the last mile to a real
server (`deploy/ship.ps1`, Let's Encrypt on a real domain, a real mail provider), so expect to read the
troubleshooting notes at the end the first time.

## What you need before you start

| Thing | Notes |
|---|---|
| **A Linux server (VPS)** | Ubuntu 24.04 LTS, **2 GB RAM**, 1 to 2 vCPUs, **at least 25 GB disk**. Any provider (Hetzner, DigitalOcean, Linode, Vultr, AWS Lightsail...). Idle, the whole stack used about 140 MB of memory; 2 GB leaves room for image processing, which uses memory in bursts. |
| **A domain name** | You will point its DNS at the server. A subdomain is fine (`kwirk.app`). |
| **An email provider** | For sign-up confirmation and password resets. Free tiers of transactional providers (Postmark, Resend, Brevo, SES...) usually cover a pilot. See [06, Email deliverability](06-operations.md). |
| **A backup bucket** | An S3-compatible bucket that is **not** on this server: Cloudflare R2 (you already have a Cloudflare account), Backblaze B2, Amazon S3 or Wasabi. A few cents a month at this size. |
| **A free heartbeat monitor** | Healthchecks.io, Better Stack or Cronitor, for alerts if the cleanup or backup jobs stop. |
| **A deploy machine** | The computer you run `ship.ps1` from: Docker Desktop, git, Node.js, and an SSH client (`ssh`, `scp`; Windows 11 includes them), on a network that allows SSH. If your usual computer sits behind a network that blocks SSH, use a second one; see "Working from two machines". |
| Optional | An OpenAI API key for the free automatic image screening (README, "Moderating"). |

Prices change, so check each provider's current pricing. A pilot like this is typically in the range of a few
dollars to about ten dollars a month, plus a domain.

## Working from two machines

Some networks block SSH sessions: a company laptop behind a corporate security client is the usual case. The
signs are that `ssh`, `scp` and `git` over SSH stall about 20 seconds after connecting and fail with "Connection
timed out", even though the port looks open, and that other servers (GitHub included) do the same. If that is
your situation, `ship.ps1` cannot run there, and the work divides naturally:

| Machine | What it does | What it needs |
|---|---|---|
| **Work machine** (behind the blocking network) | Writing and testing code, `git commit` and `git push`, the Cloudflare and hosting dashboards in a browser, and reading diagnostic reports | what you already have |
| **Deploy machine** (a network that allows SSH) | Server setup, `deploy\ship.ps1`, `deploy\diagnose.ps1`, `ssh` to the server | git, Docker Desktop, Node.js, an SSH client, the code, and an SSH key |

**The loop**

1. *Work machine:* make the change, run the tests, commit and push.
2. *Deploy machine:* `git pull`, then `deploy\ship.ps1 -Server kwirk`.
3. Something wrong? *Deploy machine:* `deploy\diagnose.ps1 -Clipboard` and paste the report into your Claude
   session on the work machine (see "When something goes wrong").
4. Fix it on the work machine, and go back to 1.

`ship.ps1` guards the hand-off: it refuses to deploy with uncommitted changes, from a copy that is behind the
remote, or from commits that are not pushed, so what is running on the server is always a version both machines
can see. Settings (`.env`) live only on the server and never travel between machines or into a chat.

### Setting up the deploy machine

- **Windows:** `winget install Git.Git Docker.DockerDesktop OpenJS.NodeJS.LTS` (the OpenSSH client is built in).
- **macOS or Linux:** install git, Node.js and Docker, plus PowerShell 7 (`pwsh`), because the scripts are PowerShell.
- **An SSH key for this machine.** Create one here, so the private half never travels:
  `ssh-keygen -t ed25519 -f $HOME/.ssh/kwirk_ed25519 -C kwirk-deploy-2`. Then authorise it on the server using the
  hosting provider's **web console** (it works over HTTPS from any network): sign in as root and run
  `echo "<the contents of kwirk_ed25519.pub>" >> /root/.ssh/authorized_keys`. If `server-prep.sh` has already run,
  append the same line to `/home/deploy/.ssh/authorized_keys` as well.
- **A shortcut,** in `~/.ssh/config` on the deploy machine:

  ```
  Host kwirk
      HostName 198.199.85.236
      User deploy
      IdentityFile ~/.ssh/kwirk_ed25519
      IdentitiesOnly yes
      StrictHostKeyChecking accept-new
  ```

  (Use `ssh root@kwirk` for the first-time setup.) Check it with `ssh kwirk docker ps` once the server is prepared.

### Getting the code onto the deploy machine

The repository is private, and a company-managed GitHub account (one whose name carries a company suffix and that
signs in through the company's single sign-on) may refuse access from other machines. In order of preference:

**A. Sign in as the same account on the deploy machine.** `gh auth login` and choose the browser, or just
`git clone https://github.com/<your account>/MegaFlair` and sign in when asked. It moves nothing anywhere: it is your own account used as
issued. Whether it works depends on your company's settings, so try it first (five minutes). If you get a
message about device compliance, network location or "not allowed", that is a deliberate company control:
stop there and take one of the options below only if you are sure it is permitted.

**B. Carry the code as a file.** A git *bundle* is the whole repository (every commit) in one file, about half a
megabyte. `deploy\bundle.ps1` makes one safely.

*On the work machine* (commit your work first):

```powershell
deploy\bundle.ps1                       # writes ~\kwirk-transfer\kwirk.bundle
deploy\bundle.ps1 -OutDir E:\           # or straight onto a USB stick
```

It refuses if there are uncommitted changes (they would be silently missing), and it scans every commit, deleted
ones included, for private keys, cloud keys, tokens and committed `.env` files, refusing if it finds any. It then
checks the bundle and writes three files: `kwirk.bundle`, `kwirk.bundle.sha256` and `RECEIVE.txt`, which holds
these same steps for the other machine. The bundle holds committed files only, never `.env` files or SSH keys.

*On the deploy machine, the first time:* copy the three files to a fixed place, check the hash, and clone:

```powershell
(Get-FileHash -Algorithm SHA256 $HOME\kwirk-transfer\kwirk.bundle).Hash       # must equal the .sha256 file
git clone $HOME\kwirk-transfer\kwirk.bundle kwirk
```

*Every later update:* make a new bundle on the work machine, copy it over the old one **at the same path**, and run
`git pull` in the checkout. Because the bundle file is that checkout's "remote", `ship.ps1` sees it as up to date and
needs no extra switch. Every bundle is complete, so nothing can get out of step if you skip one.

*Changes made on the deploy machine* (a quick fix while troubleshooting): commit them there, run `deploy\bundle.ps1`
there, carry the file back, and on the work machine run `git pull <path to that kwirk.bundle> main`, then `git push`.
Avoid editing on both machines at the same time. If a company tool blocks moving the file, that is a control to
ask IT about, not something to get around by renaming or splitting the file.

**C. A private repository on a personal account** (GitHub, GitLab, Codeberg) that you own, as a second remote.
It gives the smoothest loop (push on one machine, pull on the other), and it is the route when A is refused and
a file cannot be carried over (B). It copies the whole code and history outside the company's GitHub, and the
company's network may restrict pushing to a non-company account. If a push is blocked (a proxy page, a 403), that
is a control: stop, and do not look for a way around it.

1. In the browser, signed in to the **personal** account (not the company one), go to `github.com/new`. Owner: the
   personal account. Name: `Kwirk`. Visibility: **Private**. Leave "Add a README", ".gitignore" and "license" all
   **off**: the repository must be empty.
2. On the work machine, add it as a **second** remote named `personal`, and leave `origin` as it is, then push once:

   ```powershell
   git remote add personal https://jwkikel@github.com/jwkikel/Kwirk.git
   git push personal main
   ```

   The `jwkikel@` in the address tells git which account to use, so it cannot be mixed up with the company
   account. The first push opens a browser window to sign in as the personal account.
3. After each commit, push to both: `git push origin main` and `git push personal main`.
4. On the deploy machine: `git clone https://github.com/jwkikel/Kwirk.git` (sign in as the personal account when
   asked), then `git pull` for each update. No company account is involved there, and `ship.ps1`'s guard works as
   usual.
5. **Tidy up the work machine afterwards.** The personal account's sign-in is now stored in Windows Credential
   Manager on it. When you no longer need to push from there, open *Credential Manager, Windows Credentials*, and
   remove the entries that start with `git:https://jwkikel@github.com`.
6. GitHub Actions is enabled on a personal account, so `.github/workflows/ci.yml` will run on every push (the type
   check, the tests and the image build). That is a free extra check, but if it fails or you don't want it, turn
   Actions off in the new repository's settings.

**A note on policy.** The code was written on a company computer and lives in a company-managed GitHub account.
Whether you may copy it to your own accounts or machines is a question for your employer's policies (a manager or
the IT team can answer it), and it is worth knowing before you move anything. Option A moves nothing.

## Step 1. Create the server

1. Create an **Ubuntu 24.04 LTS** server with 2 GB RAM, in a region near your users.
2. Add your **SSH public key** when creating it (on your PC: `ssh-keygen -t ed25519` if you don't have one, and
   paste the contents of `~/.ssh/id_ed25519.pub`). Don't rely on a password.
3. Note its **public IP address**.

## Step 2. Point your domain at it

At your DNS provider, add an **A record** for the name you chose (for example `flair`) pointing at the server's
IPv4 address (and an AAAA record if you use IPv6). Check it with `nslookup kwirk.app` from your PC
before going on; Caddy can only get a certificate once the name points at the server.

## Step 3. Prepare the server (about 10 minutes, once)

From the deploy machine, in the repository folder, copy the setup script to the server and run it as root:

```powershell
scp deploy\server-prep.sh root@kwirk:/tmp/
ssh root@kwirk "bash /tmp/server-prep.sh"
```

(`kwirk` is the ssh shortcut from "Working from two machines" below; `root@SERVER_IP` works too.) It takes a few
minutes and prints each step as it goes. It:

1. installs all updates, and turns on **automatic security updates**, with an automatic reboot at 04:30 only
   when an update needs one (the stack restarts by itself afterwards);
2. creates the `deploy` user and gives it your SSH key;
3. installs **Docker Engine and the Compose plugin** from Docker's official apt repository;
4. turns on the **firewall**: SSH, HTTP and HTTPS only;
5. turns off **password logins** over SSH (keys only);
6. adds a 2 GB **swap file**, so a burst of image processing cannot kill the app;
7. creates `/opt/megaflair`.

It is safe to run again, and it will not lock you out: it refuses to continue unless a working key is already
installed for root, it validates the SSH configuration before applying it, and the firewall allows SSH before it
is switched on. If it says a reboot is needed, run `ssh root@kwirk reboot` and wait a minute.

Then open a **second** terminal and check that `ssh deploy@SERVER_IP` works (and that `docker ps` runs) before
you close the root session. The script was tested in a clean Ubuntu 24.04 container for everything except
installing Docker, the firewall and swap, which need a real server, so read its output the first time.

## Step 4. Fill in the settings

On your PC, copy the template to the server and edit it there:

```powershell
scp deploy\.env.example deploy@SERVER_IP:/opt/megaflair/.env
ssh deploy@SERVER_IP "chmod 600 /opt/megaflair/.env && nano /opt/megaflair/.env"
```

Fill in every value that has no default (the file explains each one). Generate each secret with
`openssl rand -hex 24` on the server. The ones that matter most:

- `SITE_ADDRESS` and `APP_URL`: your domain (`APP_URL` starts with `https://`).
- `POSTGRES_PASSWORD`, `CRON_SECRET`: new random values. (Use a fresh `CRON_SECRET`, not the one in your dev `.env.local`.)
- `SMTP_URL`, `MAIL_FROM`: from your email provider (next step).
- `RESTIC_REPOSITORY`, `RESTIC_PASSWORD` and the bucket keys: from your backup bucket (step 6).
- `CONTACT_EMAIL`: shown on the guidelines and privacy pages; see "Before you announce it".

**Keep a copy of `.env` in a password manager**, especially `RESTIC_PASSWORD`: without it the backups cannot be
read, and the server holds the only other copy.

## Step 5. Email

Create an account with a transactional email provider, add your domain to it, and publish the **SPF, DKIM and
DMARC** records it asks for. Put the SMTP address and password in `SMTP_URL`, and a sender on your domain in
`MAIL_FROM`. [06, "Email deliverability"](06-operations.md) has the details, a DNS checker
(`npm run mail:check -- kwirk.app --selector <the provider's selector>`) and a launch checklist. The app
refuses to start if `MAIL_FROM` isn't a real address.

That provider only **sends** mail. Also arrange for mail **to** `contact@kwirk.app` (and an address for DMARC
reports) to arrive, with a free forwarding alias or a real mailbox; see
[06, "A contact address that receives mail"](06-operations.md). The policies tell people to write to it.

## Step 6. The backup bucket

Create a bucket and an access key limited to it (Cloudflare R2: "R2 object storage", create a bucket, then
"Manage API tokens" for an access key id and secret; Backblaze B2: "Buckets", then "Application Keys"). Then in `.env`:

```
RESTIC_REPOSITORY=s3:https://<account-id>.r2.cloudflarestorage.com/your-backup-bucket   # use your provider's endpoint
RESTIC_PASSWORD=<a long random value; also stored in your password manager>
AWS_ACCESS_KEY_ID=<the bucket key id>
AWS_SECRET_ACCESS_KEY=<the bucket key>
```

The repository must be an `s3:` bucket: other kinds (`sftp:`, a local path) need credentials this setup does not
pass to the backup container, and `deploy:check` rejects them. The backup job creates the encrypted repository
itself on its first run. It keeps 14 daily and 3 weekly copies, so **the oldest copy is about five weeks old**;
the privacy policy says "about 5 weeks", taken from the same settings (a test fails if the two ever disagree).

## Step 7. First deploy

On your PC, from the repository folder, with everything committed:

```powershell
deploy\ship.ps1 -Server deploy@SERVER_IP
```

First it copies the server's `.env` to your PC for a moment and runs a **preflight check** on it (then deletes the
copy). It stops, in seconds, if anything would break the deploy: an empty or placeholder password, a `MAIL_FROM`
the app would refuse, a backup repository the stack can't reach, a password that would break the database URL,
`APP_URL` and `SITE_ADDRESS` disagreeing, or (when you deploy to a bare IP) the domain's DNS not pointing at the
server. Warnings, such as no heartbeat monitor yet, don't stop it. You can run the same check yourself, at any time,
without a server:

```powershell
npm run deploy:check -- path\to\.env --ip SERVER_IP     # add --skip-dns to stay offline
```

Then it builds the image on your PC (a few minutes; the image is about 1 GB before compression, so the first upload
takes a while on a home connection), copies it and the Compose files to the server, loads it, and starts the
stack. The database migrates before the app starts. (`-SkipPreflight` bypasses the check; a rollback never runs it.) When it finishes:

```powershell
curl https://kwirk.app/api/v1/health      # should print {"ok":true}
```

Caddy obtains the certificate on the first request (give it a minute). Open the site in a browser.

## Step 8. Make yourself the first admin

Register on the site with your real email address and confirm it from the email you receive (this also proves
the mail setup works). Then on the server:

```powershell
ssh deploy@SERVER_IP "cd /opt/megaflair && docker compose run --rm migrate node scripts/set-role.mjs you@example.com admin"
```

Reload the site: the **Admin** link appears in the header.

## Step 9. Backups, restore drill, and watching

Do these before inviting anyone; each takes minutes.

```powershell
# A first backup, now, and a look at what is stored
ssh deploy@SERVER_IP "cd /opt/megaflair && docker compose run --rm backup once && docker compose run --rm backup list"
```

Then do one **restore drill** (the commands below were run for real on this stack). It restores into scratch
storage and a scratch database, so the live site is never touched:

```bash
cd /opt/megaflair
docker compose run --rm -v megaflair-drill:/restore backup restore-db /restore/db.dump
docker compose run --rm -v megaflair-drill:/restore backup restore-images /restore
docker compose run --rm -v megaflair-drill:/restore --entrypoint sh backup -c \
  'PGPASSWORD="$POSTGRES_PASSWORD" createdb -h db -U megaflair drill && PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -h db -U megaflair -d drill --no-owner /restore/db.dump'
docker compose run --rm -v megaflair-drill:/restore \
  -e RESTORE_DATABASE_URL="postgres://megaflair:$POSTGRES_PASSWORD@db:5432/drill" -e IMAGE_STORAGE_DIR=/restore/images \
  app node scripts/verify-restore.mjs --files --max-age-hours 36
# Clean up
docker compose run --rm --entrypoint sh backup -c 'PGPASSWORD="$POSTGRES_PASSWORD" dropdb -h db -U megaflair drill'
docker volume rm megaflair-drill
```

It should end with `Restore verified.` (A `WARN` about no admin is only expected if you haven't done step 8.)
Run `export $(grep POSTGRES_PASSWORD .env)` first, so `$POSTGRES_PASSWORD` is set in your shell.

**Monitoring (all free tiers are enough):**

1. **Uptime:** a monitor on `https://kwirk.app/api/v1/health` and on `/gallery`, every minute, alerting by email.
2. **Heartbeats:** create one check for the maintenance job (expected every hour) and one for the backup (every 24 hours),
   and paste their ping URLs into `MAINTENANCE_HEARTBEAT_URL` and `BACKUP_HEARTBEAT_URL` in `.env`. Then
   `ssh deploy@SERVER_IP "cd /opt/megaflair && docker compose up -d"` to apply.
3. **Logs:** `docker compose logs -f app` shows one JSON line per problem; see [06, Monitoring](06-operations.md)
   for the events worth alerting on.

## Step 10. Smoke test

- Register a second account and confirm its email.
- In the editor, upload a photo, add a stamp, **Save**, then **Submit to gallery**.
- Sign in as your admin, open **Moderation**, approve it, and check it appears in the **Gallery** with its image.
- Like it, comment on it, and report it from the first account, then dismiss the report as the admin.
- Delete the test accounts from **Settings** (deleting erases their work too).

## Before you announce it

These are not technical, and the site is only a pilot until they are done:

- [ ] **`CONTACT_EMAIL`** (`contact@kwirk.app` in the template) is set **and receives mail**: send it a test message
      from an outside account. The guidelines and privacy pages show it for copyright notices and privacy requests.
- [ ] A **legal read** of the [guidelines](../src/app/guidelines/page.tsx) and [privacy policy](../src/app/privacy/page.tsx),
      with the backup retention stated: about **five weeks** with the settings above.
- [ ] A plan for **illegal-imagery** matching ([05](05-decisions-and-open-questions.md), question 40).
- [ ] Email checklist in [06](06-operations.md) complete; heartbeat and uptime alerts tested by switching something off once.

## Looking after it

**Update the site:** commit your change, then `deploy\ship.ps1 -Server deploy@SERVER_IP`. The app restarts
(expect it to be unavailable for roughly half a minute), and database changes apply automatically first.

**Go back to the previous version:** `deploy\ship.ps1 -Server deploy@SERVER_IP -Rollback <previous tag>`. The tag is a
short git hash; the script prints it, and `docker images` on the server lists the ones still stored. Database changes
only go forward, so if a new version changed the schema and you must go back, restore the backup taken before it
instead.

**Day to day (all from `/opt/megaflair` on the server):**

| To do this | Run |
|---|---|
| See what is running | `docker compose ps` |
| Read the app's log | `docker compose logs -f --tail 100 app` |
| Change a setting | edit `.env`, then `docker compose up -d` |
| Restart everything | `docker compose restart` |
| Run a backup now | `docker compose run --rm backup once` |
| See disk use | `df -h /` and `docker system df` |

**A short monthly check (10 minutes):** the heartbeat checks are green; `docker compose run --rm backup list` shows
snapshots from the last day; disk is under 80%; `apt list --upgradable` (security updates install themselves,
but a kernel update needs a reboot: `sudo reboot`, and everything restarts by itself); and `npm audit --omit=dev`
on your PC (GitHub Actions is off for this repository, so nothing runs it for you).

**Certificates renew by themselves.** Keep the `caddy_data` volume (the compose file does) and ports 80 and 443 open.

**If the server dies:** create a new one (steps 1 to 4, with the same `.env` from your password manager), run
`ship.ps1`, then restore the newest backup into it (the restore drill commands, restoring over the new empty
database instead of a scratch one), and **delete again anyone who deleted their account since that backup**
([06, "Backups and people who deleted their account"](06-operations.md)). Plan on an hour or two.

## When something goes wrong

Run this on the **deploy machine**:

```powershell
deploy\diagnose.ps1 -Clipboard          # add -Server deploy@SERVER_IP if you have no "kwirk" shortcut
```

It saves a report to `deploy/.diagnostics/` (git-ignored) and copies it to the clipboard. Paste it into your
Claude session on the work machine, which can read it, tell you what is wrong, and change the code if that is the
fix. The report covers:

- **From outside:** whether the server's ports answer, whether SSH completes, what `kwirk.app` resolves to, and
  whether the public health check answers over HTTPS with a valid certificate.
- **Your settings:** the `.env` preflight check, run on a temporary copy that is deleted straight away.
- **On the server (read-only):** disk, memory, swap, pending updates and reboot, firewall and open ports, Docker,
  container status, the certificate Caddy is serving, counts of app error events by kind, database counts,
  recent backup events and snapshots, the last maintenance runs, and the last 120 log lines of every service.

Passwords, keys, tokens, `Authorization` headers and email addresses are removed on the server before the text
leaves it, and `.env` values are never printed (only whether each setting is set, and its length). Read the report
before you paste it anyway. If SSH cannot connect, the report is still produced with everything that can be
checked without it, and it says why SSH failed.

If you can only reach the server through the hosting provider's **web console**, run
`bash /opt/megaflair/diagnose-remote.sh` there (`ship.ps1` puts it in place).

## What this setup trades away

Honest limits, accepted for simplicity:

- **One server.** If it is down or being updated, so is the site. Deploys take it down for about half a minute.
  A hosting-provider outage is an outage for you.
- **Images on the server's disk.** Safe because of the daily backup, but a day of uploads can be lost if the disk dies
  between backups. If that matters, move to an S3-compatible bucket (set `IMAGE_STORAGE=s3` and the `S3_*`
  settings; existing images would need copying across).
- **No Redis.** Rate limits are kept in the app process, which is correct for one process (they reset if it restarts).
- **No staging environment.** You deploy straight to the live site; the backups and rollback are the safety net.
- **A large image.** The app image is about 1 GB, so each deploy uploads a lot over a slow connection. If that hurts,
  build on the server instead (`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`
  from a cloned repository; add 2 GB of swap first on a 2 GB machine).

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `ssh` or `scp` stalls about 20 seconds and fails with "Connection timed out" after the handshake (the host key was accepted, and other hosts such as github.com behave the same) | This network or computer blocks SSH sessions. Use the deploy machine (see "Working from two machines"). Do not keep retrying here. `deploy\diagnose.ps1` records exactly where it stops. |
| `ssh` says "Permission denied (publickey)" | The server does not have this machine's key. Authorise it from the provider's web console (see "Setting up the deploy machine"). |
| `ssh` says "REMOTE HOST IDENTIFICATION HAS CHANGED" | The server was rebuilt, so its identity changed. If you did that on purpose, remove the old line with `ssh-keygen -R <ip>`. If not, stop and find out why. |
| `ship.ps1` stops with "No .env" | Do step 4 first: the file must exist on the server. |
| `ship.ps1` says the working tree has uncommitted changes | Commit first; the deployed version is always a known commit. |
| `ship.ps1` says this copy is behind, or has commits that are not pushed | `git pull` on the deploy machine (with a bundle: copy the newest `kwirk.bundle` over the old one first), or push from the machine that has the new commits, so both machines agree on what is deployed. |
| `bundle.ps1` says the history appears to contain secrets | Believe it. Rotate the secret, then remove it from the history before the code goes anywhere. Use `-SkipSecretScan` only for a confirmed false alarm. |
| Browser shows a certificate warning, or the site won't load over https | The domain doesn't point at the server yet, or ports 80 and 443 are blocked. Check DNS (`nslookup`), the firewall (`ufw status`) and the provider's own firewall; then `docker compose logs caddy`. |
| `docker compose` refuses to start and names a variable | A required setting in `.env` is empty. The message says which. |
| The app container keeps restarting, log says "Invalid production configuration" | It lists exactly what is wrong (often `MAIL_FROM` or `APP_URL`). Fix `.env`, then `docker compose up -d`. |
| Sign-up works but no email arrives | Check `docker compose logs app` for `mail_failed`, then the email provider's dashboard, then `npm run mail:check`. Spam folder too. |
| `backup list` shows nothing, or the log says `backup_failed` | Check `RESTIC_REPOSITORY`, the bucket keys and the bucket name; `docker compose logs backup`. |
| Disk filling up | `docker system df`; `docker image prune -a --filter until=168h`; check the image volume's size and the logs (they rotate at 10 MB x 5 per service). |
| You lost `RESTIC_PASSWORD` | The existing backups cannot be read. Set a new one (a new repository starts empty) and take a backup at once. This is why it lives in a password manager. |
