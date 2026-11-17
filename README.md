# MegaFlair

Upload an image, decorate it with stamps and effects, download it, or submit it to a moderated gallery.

Design documents: [docs/](docs/README.md).

## Prerequisites

- Node.js 20+ (22 recommended) and npm
- Docker (for local Postgres; Redis is opt-in)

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

Redis is not needed yet. When rate limiting is built: `docker compose --profile redis up -d`.

**Object storage:** none is configured. The `minio/minio` image is no longer published on Docker Hub and its
quay.io mirror requires authentication, so pick an S3-compatible store when the image upload pipeline is built.
The `S3_*` values in `.env.example` are placeholders until then.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Start Next.js at http://localhost:3000 (needs Postgres: `npm run services:up`) |
| `npm run typecheck` | TypeScript check |
| `npm test` | Unit tests (Vitest); no services needed |
| `npm run test:db` | Database integration tests against a separate `megaflair_test` database (created and migrated automatically). Needs `services:up`. |
| `npm run e2e` | End-to-end tests (Playwright). First run: `npx playwright install chromium`. Builds and starts a production server itself, or reuses whatever is on port 3000. Needs `services:up` and `db:migrate`. |
| `npm run db:generate` / `db:migrate` | Create and apply Drizzle migrations |
| `npm run user:set-role -- <email> <role>` | Set a user's role (`user`, `moderator`, `admin`). This is how the first admin is created. |

## Accounts

Register and sign in at `/sign-in`. To make yourself an admin (there is no admin until you do this):

```bash
npm run user:set-role -- you@example.com admin
```

Password-reset emails are printed to the **server console** in development (look for `[mail]` lines running
`npm run dev`). A production build refuses to send until a real mail provider is configured in
`src/modules/auth/mailer.ts`.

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

Next up: production readiness (email verification and a real mail provider, S3-compatible image storage, scheduled
orphan cleanup, a shared rate limiter, content scanning, and reviewed guidelines text).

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
