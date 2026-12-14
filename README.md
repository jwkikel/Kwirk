# Kwirk

Upload an image, decorate it with stamps and effects, download it, or submit it to a moderated gallery.

Design documents: [docs/](docs/README.md).

## Prerequisites

- Node.js 20+ (22 recommended) and npm
- Docker (for local Postgres, Redis, and a test S3 server)

## Getting started

```bash
npm install
cp .env.example .env.local
npm run services:up
npm run db:migrate
npm run dev
```

On Windows PowerShell, use `Copy-Item .env.example .env.local` instead of `cp`.

Run `npm run db:generate` only after changing `src/db/schema.ts`; it writes a new migration into `drizzle/`.

`services:up` starts Postgres, Redis (shared rate limits; used when `REDIS_URL` is set), and a test S3 server on
port 9090 (only used when `IMAGE_STORAGE=s3`, and by the S3 tests). Development defaults to images on local disk
and per-process rate limits, so only Postgres is required to run the app.

## Troubleshooting

**Buttons (including Sign in) do nothing.** They stay disabled until the page's scripts have started. If a yellow
"still loading its scripts" notice appears at the bottom of the page, the scripts were blocked. The usual cause in
development is opening the site from an address the dev server doesn't know. Use **http://localhost:3000** or
**http://127.0.0.1:3000**. For another host (a network address, a tunnel name), add it to `.env.local` and restart
`npm run dev`:

```
DEV_ALLOWED_ORIGINS=192.168.1.20,my-tunnel.example.dev
```

Other causes: a browser extension blocking scripts, or an old tab from before a restart (reload it). The server log
says `Blocked cross-origin request to Next.js dev resource` when it is the host.

**"Submit to gallery" does nothing, or says to verify your email.** Public actions need a confirmed email address; see
**Accounts** above for how to confirm one in development.

**Signed in, but the header still says "Sign in".** Cookies from a production build (`npm start`) are marked
`Secure`, which browsers other than Chrome and Firefox refuse over plain `http`. Use `npm run dev` locally.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Start Next.js at http://localhost:3000 (needs Postgres: `npm run services:up`) |
| `npm run typecheck` | TypeScript check |
| `npm test` | Unit tests (Vitest); no services needed |
| `npm run test:db` | Integration tests against a separate `megaflair_test` database (created and migrated automatically), plus Redis (database 15) and the S3 test server. Needs `services:up`. |
| `npm run e2e` | End-to-end tests (Playwright). First run: `npx playwright install chromium`. Builds and starts a production server on port 3000 for most tests, and a development server on port 3100 for the few that only go wrong under `next dev` (`*.dev.spec.ts`); each is reused if already running. Needs `services:up` and `db:migrate`. |
| `npm run db:generate` / `db:migrate` | Create and apply Drizzle migrations (development) |
| `npm run db:deploy` | Apply migrations using only runtime dependencies (what the production image runs) |
| `npm run user:set-role -- <email> <role>` | Set a user's role (`user`, `moderator`, `admin`). This is how the first admin is created. |
| `npm run deploy:check -- <path to .env>` | Check a deployment `.env` before it reaches the server (`deploy\ship.ps1` does this for you). |
| `npm run test:deploy-scripts` | Test the deployment helpers: the server-side shell scripts (`deploy/server-prep.sh`, `deploy/diagnose-remote.sh`) in a clean Ubuntu container, and `deploy/bundle.ps1` in throwaway repositories. Needs Docker and git. |
| `deploy\bundle.ps1` | Pack the whole repository into one small file to carry to another machine (see [docs/07-deploying.md](docs/07-deploying.md), "Working from two machines"). |
| `npm run backup:verify`, `npm run mail:check`, `npm run mail:test`, `npm run maintenance` | Operations helpers; see [docs/06-operations.md](docs/06-operations.md). |

## Accounts

Register and sign in at `/sign-in`. To make yourself an admin (there is no admin until you do this):

```bash
npm run user:set-role -- you@example.com admin
```

New accounts must confirm their email address before they can submit work, comment, like, or report (the editor and
your own projects work without it). **In development no email is sent** (there is no mail server): the yellow banner
at the top of the page has a **Show the confirmation link** button; open the link and press **Confirm my email**. The
same link is printed in the terminal running `npm run dev` (`[mail]` lines), which is also where password-reset links
appear. In production, mail is sent through the SMTP server named by `SMTP_URL`.

## Deploying

**The simplest route for a pilot is one small server running everything in Docker Compose** (the app, Postgres,
an HTTPS proxy with automatic certificates, an hourly maintenance job and a daily encrypted backup). The step-by-step
guide is [docs/07-deploying.md](docs/07-deploying.md); the files are in `deploy/`, and `deploy\ship.ps1` builds the image
on your PC and deploys it over SSH.

A `Dockerfile` builds the production image. `.github/workflows/ci.yml` defines the type check, all three test suites,
a dependency audit and the image build, for hosts where GitHub Actions is allowed. It does not run on this
repository's GitHub account (Actions is disabled there), so run `npm run typecheck`, `npm test`, `npm run test:db`
and `npm run e2e` yourself before deploying.

To run the image by hand instead:

```bash
docker build -t megaflair .
docker run --rm --env-file .env.production megaflair node scripts/migrate.mjs   # apply migrations
docker run -d -p 3000:3000 --env-file .env.production megaflair                 # run the app
```

Put the app behind a reverse proxy that terminates HTTPS and appends the client address to `X-Forwarded-For`.
**Required settings** (the app exits at startup, listing what is wrong, if any is missing or unsafe):

| Setting | Meaning |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `APP_URL` | Public site address, **https** (used in email links) |
| `SMTP_URL`, `MAIL_FROM` | Any SMTP provider, e.g. `smtps://user:pass@smtp.example.com:465` |
| `IMAGE_STORAGE=s3` + `S3_*` | Required if you run more than one server; the bucket must be **private** |

**Recommended:** `REDIS_URL` (limits shared across servers), `TRUSTED_PROXY_HOPS` (how many proxies sit in front;
default 1), and `CRON_SECRET` with a scheduler running the maintenance job about hourly:

```bash
CRON_SECRET=... MAINTENANCE_URL=https://your.site npm run maintenance
```

[docs/06-operations.md](docs/06-operations.md) has recipes for cron, systemd, Kubernetes and cloud schedulers, and
how to check a run worked.

See `.env.example` for every setting, and `docs/05` (open questions 39 to 45) for what a launch still needs: a content
scanner, scheduling, email deliverability, backups, and monitoring.

## Layout

```
docs/            design documents
src/app/         Next.js routes (pages and /api/v1)
src/db/          Drizzle schema (mirrors docs/02-data-model.md) and client
src/lib/         authz, submission state machine, API wrapper, CSRF check, rate limiter (unit tested)
src/editor/      guest editor: document schema, pure ops, history, Konva canvas and UI, IndexedDB store
e2e/             Playwright tests
src/modules/     domain modules (see its README)
```

## Status

| Area | State |
|---|---|
| Guest editor (`/editor`) | **Working**: upload, stamps, text, 7 effects, layers, undo/redo, PNG download, autosave to IndexedDB |
| Database | Two migrations applied; integration tests confirm the database enforces its constraints |
| Accounts and sessions | **Working**: register, sign in/out, password reset, settings (profile, password, delete), role-aware header, guarded pages with real 403s |
| Projects and uploads | **Working**: Save, reopen, rename, delete, previews, version-checked saves, guest-to-account handoff, hardened image pipeline, access-checked image serving |
| Submissions and gallery | **Working**: submit from the editor, My Submissions and private preview, withdraw, resubmit, public gallery with sorting, tag filter and paging, item pages, author profiles, home-page teaser, guidelines page |
| Moderation | **Working**: submission queue (oldest first), review page with the author's record and prior decisions, approve / reject / unpublish with reasons, self-review block, report queue (dismiss, or unpublish / remove comment), direct comment removal, moderation log |
| Social | **Working**: likes (with counts on cards and pages), plain-text comments with tombstones, reports on work and on comments |
| Production readiness | **Built and tested**: email verification (SMTP), Redis-shared rate limits, S3-compatible image storage, startup configuration check, security headers and CSP, maintenance endpoint, image-scanner hook, Dockerfile, CI. **Needs the operator**: SMTP and S3 accounts, a scheduler, a scanner choice, reviewed guidelines |
| Admin | **Working**: user search and detail, role changes (last-admin and self-change protection), suspensions (impose, lift, history), audit log with filters, asset catalogue (rename, retire, restore; the editor palette follows it) |

## Moderating

Make a moderator (needs a registered account), then open **Moderation** in the header or go to `/mod`:

```bash
npm run user:set-role -- you@example.com moderator
```

You can't approve or reject your own submissions, so use a second account to try the full flow: submit from
one account, approve from the moderator account, and watch it appear in `/gallery`. Rejections and takedowns
need a reason, which the author sees. Every decision is recorded in the log at `/mod/log`.

Signed-in users can like, comment on, and report approved work from its page in the gallery. Reports land in
**Moderation → Reports**, where a moderator dismisses them or acts (unpublish the work, or remove the comment).
Moderators can also remove a comment directly from its page.

## Administering

Make the first admin with `npm run user:set-role -- you@example.com admin`, then open **Admin** in the header:

- **Users** (`/admin/users`): search by email or name, open a user to change their role or suspend them. You can't
  change your own role or suspend yourself, and the last admin can't be demoted. A suspended user can read but not
  post, like, comment, submit or report.
- **Audit log** (`/admin/audit`): every moderation and admin action, filterable by action, actor or target.
- **Asset catalogue** (`/admin/assets`): retire or restore built-in stamps and effects, or rename them. The editor
  hides retired ones from its palette; projects that already use them keep working.

**Automatic screening** is optional: set `OPENAI_API_KEY` and each submitted image is checked with OpenAI's free
moderation endpoint. Flagged work shows a warning to moderators and sorts to the top of the queue; it is never
rejected automatically. The image is sent to OpenAI, so disclose that in your privacy policy.

Still to do before a public launch (see `docs/05`, questions 20 and 39 to 45): a contact address for the guidelines
(`CONTACT_EMAIL`) and a legal read of them, illegal-imagery matching, scheduling the maintenance job, email deliverability setup (guide, `npm run mail:check` and `npm run mail:test` in
[docs/06-operations.md](docs/06-operations.md)), and setting up backups and monitoring (same guide:
`npm run backup:verify` checks a restore; logs are JSON lines with events to alert on).

## Submissions and the gallery

In the editor, **Submit to gallery** saves the project if needed, then asks for a title, description, tags, and
acceptance of the [guidelines](src/app/guidelines/page.tsx). The submission is **Pending review** and visible only to
you (see **Submissions**). You can withdraw it, and after a rejection you can edit the project and submit again.

- One submission per project can be pending at a time (enforced by the database).
- Public pages and API only ever show approved work, through one shared rule
  (`src/modules/gallery/visibility.ts`).
- The gallery is server-rendered: sorting, tag filtering, and paging are plain links.

## Projects and images

Signed-in users press **Save** in the editor; projects appear under **Projects**. Guests who press **Save to
account** are taken through sign-in and their draft is saved automatically on return.

- Uploaded images are sanitised on the server (decoded and re-encoded, metadata stripped, size and pixel limits)
  and stored on local disk under `.data/images` (git-ignored). Set `IMAGE_STORAGE_DIR` to move them.
- Images are only served to people allowed to see them, via `/api/v1/images/:id`.
- `USER_IMAGE_QUOTA_BYTES` sets the per-user storage limit (default 200 MB).
- Orphaned uploads are not cleaned up automatically yet (see `docs/05`, open question 16).

## Renaming the product

The public name is defined in one place, `src/lib/brand.ts`: edit `SITE_NAME` (and `SITE_TAGLINE` if you like).
Page titles, the home page, email subjects and text, the guidelines and privacy pages, the editor's download
filename and the reserved display name all read from it, and a test (`src/lib/brand.test.ts`) fails if the name is
ever typed out anywhere else in the app. The whole test suite was run with other names ("Q-Wirk", "Kwirk") to
check that a one-line change is enough.

Then change what is not code:

- **Settings:** `SITE_ADDRESS` and `APP_URL` (the new domain), `MAIL_FROM` (display name and an address on the new
  domain), `CONTACT_EMAIL`. The new sending domain needs its own SPF, DKIM and DMARC records
  ([docs/06-operations.md](docs/06-operations.md)).
- **Docs and README:** they use the old name in their prose; a find-and-replace is fine.

**Do not rename these internal identifiers** (they are invisible to visitors, and changing them on a running site
loses or splits data):

| Identifier | Where | Why it stays |
|---|---|---|
| `megaflair-guest` (browser database) | `src/editor/guest-store.ts` | Guests' saved, unsubmitted drafts live under this name; a new name would orphan them. |
| `megaflair:admin-changes`, `megaflair:maintenance` | database lock keys | Two versions running side by side during a deploy would stop sharing the lock. |
| `megaflair` database, user and `megaflair_test` | Compose files, `vitest.int.*`, e2e | Internal names; renaming a live database is real work for no benefit. |
| `megaflair-prod` project, `megaflair` image, `/opt/megaflair` | `deploy/` | The Compose project name prefixes the volume names. Renaming it on a server that already has data makes Compose start with **empty** volumes (the data is still there under the old names). |

Before the **first** deploy nothing is stored yet, so you may rename the `deploy/` names too if you want them to
match; after that, leave them.

## Known dev-only audit findings

`npm audit` reports moderate issues in `esbuild` through `drizzle-kit`'s legacy loader. They affect only the
esbuild dev server, which `drizzle-kit` does not run, and no fix is available without downgrading `drizzle-kit`. Runtime
dependencies (`drizzle-orm`, `sharp`, `zod`, `next`) are on patched versions.

## Differences from the design docs

- A `sessions` table was added (needed for database-backed sessions) and a `submission_tags` join table makes the Submission-Tag many-to-many concrete.
- A `password_reset_tokens` table was added, and email and display name are unique case-insensitively (`lower()` indexes).
- CSRF protection is a same-origin check on state-changing requests (plus `SameSite=Lax` cookies), not a per-request token.
- Submissions gain a `thumbnail_image_id`, a partial unique index (one pending per project), and length checks; tags have a format check.
- Projects carry a `version` (sent as `If-Match`), `stored_images` records its `owner_id`, and `submissions.project_id` is nullable (set to NULL when the project is deleted). Saving a stale version is **412**, not 409.
- The audit log gains the actions `lift_suspension` and `asset_update` and the target type `asset`; assets get a unique name per kind and length checks.
- `comments` gains `removed_by` (author or moderator) and checks on body length and tombstone consistency; `reports` gains checks on note length and open/resolved consistency.
- `submissions` has a DB check constraint for the self-review rule, in addition to the application check.
