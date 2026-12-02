# 3. API Surface

JSON REST API under `/api/v1`, cookie-based session auth. Role shorthand: `—` anyone including guests, `U` signed-in user, `M` moderator or admin, `A` admin only.

## Conventions

| Topic | Decision |
|---|---|
| **Auth** | Session cookie (`HttpOnly`, `SameSite=Lax`; `__Host-` prefix and `Secure` in production). CSRF: state-changing requests must be same-origin, checked with `Sec-Fetch-Site`, falling back to `Origin` vs `Host`. **Implemented** (replaces the earlier "CSRF token" sketch). |
| **IDs** | Non-guessable UUIDs in all URLs. |
| **Lists** | Cursor pagination: `?limit=&cursor=`, response `{ items, next_cursor }`. |
| **Errors** | `{ error: { code, message, fields? } }`. Statuses: 400/422 validation, 401 not signed in, 403 not allowed, 404, 409 state conflict, 429 rate-limited. |
| **Not-public items** | A submission that is not `approved` returns **404** on public routes. Owners and moderators use separate private routes. |
| **Idempotency** | `PUT`/`DELETE` for likes. `POST` for creates, with optional `Idempotency-Key` on submit. |
| **Suspended users** | Writes return 403 `account_suspended`. Reads still work. |

## Auth and account

| Method | Path | Role | Purpose / page |
|---|---|---|---|
| POST | `/auth/register` | — | Sign up |
| POST | `/auth/login` | — | Sign in (rate-limited) |
| POST | `/auth/logout` | U | Sign out |
| POST | `/auth/password-reset/request` | — | Send reset email; always 202 |
| POST | `/auth/password-reset/confirm` | — | Set new password with token |
| POST | `/auth/email-verification/request` | U | **Implemented.** Send (or re-send) the confirmation link to the account's address; earlier links stop working. `{ verified, sent }`. 503 `mail_failed` if the mail could not be handed over; 429 after 5 an hour. Allowed while suspended. |
| POST | `/auth/email-verification/confirm` | — | **Implemented.** Body `{ token }`. Single use, expires after 24 hours, only valid for the address it was sent to. Public (the token is the credential), and it does not sign anyone in. 400 `invalid_or_expired_token`. |
| GET | `/me` | U | Current user and role (including `emailVerified`); builds the role-aware header |
| PATCH | `/me` | U | Update display name and email |
| POST | `/me/password` | U | Change password |
| DELETE | `/me` | U | Delete account: anonymises the profile and erases the user's projects, images, submissions, comments and likes (moderation log kept) |

### Verified email

Submitting, commenting, liking (but not unliking), and reporting require a confirmed email address and return **403 `email_unverified`** otherwise. Everything private (editor, projects, uploads, withdrawing, deleting your own comment) works without it. Changing the address clears verification; completing a password reset sets it.

## Operations

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | — | **Implemented.** Readiness: `{ ok: true }` (200) only when the database answers within 3 seconds, otherwise 503. Never cached. |
| POST | `/internal/maintenance` | `Authorization: Bearer <CRON_SECRET>` | **Implemented.** Housekeeping for a scheduler to call about hourly: deletes uploads never attached to anything (older than a day), expired sessions, and spent or expired reset and verification tokens. Returns counts, or `{ skipped: true }` if another run holds the lock. 404 when `CRON_SECRET` is unset or shorter than 24 characters; 401 for a wrong secret (constant-time comparison). |

## Editor support

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/assets?kind=&category=` | — | **Implemented.** `{ items: [{ id, kind, name, category }] }`, active assets only, `Cache-Control: public, max-age=60`. The editor reads it on load to decide which built-in stamps and effects to offer; if it can't, it offers all of them. |

Guests call no project or upload endpoint; the guest editor works client-side.

## Projects (owner only)

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/me/projects` | U | My Projects list (summaries, no document). **Implemented.** Capped at 200 projects per user, so it returns one page: `{ items }`, no cursor. |
| POST | `/me/projects` | U | Create from Save; also the guest-to-account handoff. Body `{ name?, sourceImageId, document }`; the image must be the caller's own, and `document.canvas` must match its size. 201 with `ETag`. **Implemented.** |
| GET | `/me/projects/:id` | U, owner | Open in Editor. Returns the document and `ETag: "<version>"`. **Implemented.** |
| PUT | `/me/projects/:id` | U, owner | Save document. **`If-Match: "<version>"` is required**: 428 if absent, 400 if malformed, **412 `version_conflict`** if stale (the earlier draft said 409). Atomic compare-and-set. **Implemented.** |
| PATCH | `/me/projects/:id` | U, owner | Rename. Does not change the version. **Implemented.** |
| PUT | `/me/projects/:id/thumbnail` | U, owner | Replace the preview image (multipart, up to 1 MB, re-encoded to WebP at most 512 px). Does not change the version. **Implemented** (new in this iteration). |
| DELETE | `/me/projects/:id` | U, owner | Delete the project and the images only it used. 409 `has_pending_submissions` while a submission awaits review; published submissions are unaffected. **Implemented.** |
| POST | `/me/images` | U | Upload a source image (multipart field `file`, up to 10 MB). The real format is decoded from the bytes; only PNG, JPEG, and WebP are accepted; the image is re-encoded (EXIF and any appended data are dropped), orientation is applied, and it is downscaled to 4096 px. Per-user quota (200 MB default). **Implemented.** |
| GET | `/images/:id` | — | Serve image bytes with an access check; anything the caller may not see is a plain 404. See "Image access" below. **Implemented** (new in this iteration). |

### Image access

`GET /images/:id` allows: the uploader; anyone, for the snapshot of an **approved** submission; and moderators, for the snapshot of any submission (so they can review it). Moderators cannot read other users' private source images or thumbnails. Responses carry `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`; owner-only images are `Cache-Control: private, immutable` (an id's content never changes), public ones `public, max-age=3600`.

## Submissions (owner side)

| Method | Path | Role | Purpose |
|---|---|---|---|
| POST | `/me/projects/:id/submissions` | U, owner | **Implemented.** Multipart: `file` (the rendered image), `title`, `description`, `tags` (JSON array string), `guidelinesAccepted` (`"true"`). Creates `pending`, plus a 480 px WebP thumbnail. 422 for bad fields (reported per field), `invalid_image`, 413 for oversize, 404 for a project that isn't yours, **409 `already_pending`** (one pending submission per project, enforced by a partial unique index) and **409 `too_many_pending`** (10 per user). Rate-limited to 10 per hour. |
| GET | `/me/submissions?status=&limit=&offset=` | U | **Implemented.** My Submissions, newest first, as `{ items, total }`. Uses limit/offset rather than a cursor, since it is private and small. |
| GET | `/me/submissions/:id` | U, owner | **Implemented.** Private preview with status and rejection reason. Someone else's is a 404. |
| POST | `/me/submissions/:id/withdraw` | U, owner | **Implemented.** `pending → withdrawn`; **409 `invalid_transition`** otherwise (including when a moderator decided in the meantime). Allowed for suspended users. |

Resubmitting is another `POST …/submissions`, allowed once the previous one is no longer pending. There is no PUT on a submission. The submit request carries the snapshot itself, so what moderators review and the gallery shows is exactly the uploaded image (re-encoded by the server).

## Gallery (public)

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/gallery?sort=newest\|likes&tag=&author=&limit=&cursor=` | — | **Implemented.** Approved only, as `{ items, nextCursor }`. Keyset pagination: the cursor encodes the sort key, publication time (microsecond precision) and id, so pages stay stable as items are added and ties never repeat or skip. `limit` is 1–60 (default 24). A bad or mismatched cursor is **400 `invalid_cursor`**. |
| GET | `/gallery/:id` | — | **Implemented.** Item; 404 unless approved (and published). `liked_by_me` arrives with the social features. |
| GET | `/gallery/:id/comments` | — | **Implemented.** Thread; removed comments are tombstones. See "Interaction". |
| GET | `/tags?q=` | — | **Implemented.** Autocomplete from tags used on approved work, most used first. The prefix is normalised, so it can never act as a LIKE pattern. |
| GET | `/users/:id` | — | **Implemented.** Author profile; 404 unless the user is active and has approved work. |
| GET | `/users/:id/gallery` | — | **Implemented.** Author's approved items (same shape and pagination as `/gallery`). |

Every public read path filters through one shared rule, `publiclyVisible()` in `src/modules/gallery/visibility.ts`: status `approved` **and** a publication time. Public responses contain no email, storage keys, or owner ids.

## Interaction

| Method | Path | Role | Purpose |
|---|---|---|---|
| PUT | `/gallery/:id/like` | U | **Implemented.** Like, idempotent. Returns `{ liked, likeCount }`. 300/hour per user. |
| DELETE | `/gallery/:id/like` | U | **Implemented.** Unlike, idempotent. |
| POST | `/gallery/:id/comments` | U | **Implemented.** Body `{ body }`: plain text, 1 to 1000 characters after trimming. 201 `{ comment, commentCount }`. 30/hour per user. |
| DELETE | `/comments/:id` | U, author | **Implemented.** Delete own comment (becomes a tombstone). Someone else's is a 404. Allowed for suspended users. Idempotent. Returns `{ commentCount }`. |
| POST | `/gallery/:id/reports` | U | **Implemented.** Body `{ category: spam\|inappropriate\|copyright\|other, note? }` (note up to 500). 201 `{ report: { id } }`. 20/hour per user. |
| POST | `/comments/:id/reports` | U | **Implemented.** Same body. Only visible comments on public work can be reported. |
| GET | `/me/activity` | U | My Activity (optional, not built) |

Likes, comments, and reports on anything not publicly visible (pending, rejected, withdrawn, unpublished, or unknown) are a plain **404**, and so is reporting a comment that has been removed. Duplicate reports are 409 `already_reported`. Suspended users get 403 `account_suspended` on likes, comments, and reports. Comment bodies are plain text; clients must render them as text.

Comment listing (`GET /gallery/:id/comments?limit=&offset=`) is **implemented** and public: oldest first, `{ items, total, commentCount }`, where `total` counts tombstones and `commentCount` only visible comments. A removed comment is `{ status: "removed", body: null, removedBy: "author" | "moderator" }`: its text is never served. Items carry `mine` for the viewer and no author id. Oldest-first with tombstones means a page's positions never shift, so limit/offset is stable here.

## Moderation

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/mod/summary` | M | **Implemented.** `{ pending, approved }` counts (reports join later) |
| GET | `/mod/submissions?status=&limit=&offset=` | M | **Implemented.** Queue as `{ items, total }`; `pending` (default) is oldest first, other statuses newest first. Each item carries `isOwn`. |
| GET | `/mod/submissions/:id` | M | **Implemented.** `{ submission, next }`: the work, the author's track record (total/approved/rejected), and prior decisions on it. |
| POST | `/mod/submissions/:id/approve` | M | **Implemented.** `pending → approved`, sets `published_at`; 403 `self_review` on own item; 409 `invalid_transition` otherwise (including when someone else just decided). |
| POST | `/mod/submissions/:id/reject` | M | **Implemented.** `pending → rejected`; body `{ reason }` required (422), up to 500 characters; 403 `self_review`. |
| POST | `/mod/submissions/:id/unpublish` | M | **Implemented.** `approved → unpublished`; body `{ reason }` required. Allowed on one's own approved work. |
| GET | `/mod/log?action=&limit=&offset=` | M | **Implemented.** Decision log, newest first, read-only. |
| GET | `/mod/reports?status=open` | M | **Implemented.** Queue as `{ items, total }` (oldest first while open). Each item has the reporter, the target (a comment's text is excerpted) and `otherOpen`. |
| GET | `/mod/reports/:id` | M | **Implemented.** `{ report, next }` with the full target (moderators can read a removed comment), other reports on it, and decisions already made on it. |
| POST | `/mod/reports/:id/dismiss` | M | **Implemented.** `open → dismissed`; optional `{ reason }`; the body may be empty. 409 if already settled. |
| POST | `/mod/reports/:id/action` | M | **Implemented.** `open → actioned`; body `{ effect: "remove_comment" \| "unpublish_submission", reason }`. The effect must fit the target (422 `wrong_effect`). One transaction; it also settles every other open report on the same target. |
| POST | `/mod/comments/:id/remove` | M | **Implemented.** Remove a comment outside the report flow; `{ reason }` required. |

`/mod/summary` now also returns `openReports`, and `/mod/log` can filter on `remove_comment` and `dismiss_report`.

Transitions are **action endpoints**, not a free-form `PATCH status`, so validation, required reason, and audit entry live in one place. Every one writes a `MODERATION_ACTION` in the same transaction as the status change (a conditional update, so a decision racing a withdrawal or another moderator changes nothing and is a 409). Decision responses are `{ submission, next }`, where `next` is the oldest pending submission the moderator may review, so the UI can offer a "next" link. Suspended moderators are blocked from decisions like any write.

## Administration

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/admin/users?q=&role=&includeDeleted=&limit=&offset=` | A | **Implemented.** `{ items, total }`. `q` matches email or display name, case-insensitively; `%` and `_` are literal. Deleted accounts are hidden unless asked. |
| GET | `/admin/users/:id` | A | **Implemented.** `{ user }` with role, status, suspension history, and activity counts (projects, submissions by status, comments, likes given, reports filed). |
| PUT | `/admin/users/:id/role` | A | **Implemented.** Body `{ role, reason? }`. 403 `self_change` for your own account; 409 `last_admin` when it would remove the only admin; 409 `user_deleted`. Setting the current role is a no-op that records nothing. Takes effect immediately. |
| POST | `/admin/users/:id/suspensions` | A | **Implemented.** Body `{ reason, endsAt? }` (`endsAt` ISO with offset, in the future, at most 5 years; omitted means until lifted). 201 `{ user }`. 403 `self_change`; 409 `already_suspended`; 409 `user_deleted`. |
| DELETE | `/admin/users/:id/suspensions/:sid` | A | **Implemented.** Ends the suspension now (the row stays as history). 409 `not_active` if it is already over. |
| GET | `/admin/audit?actor=&action=&target=&limit=&offset=` | A | **Implemented.** The full audit trail, newest first, with user targets labelled. Read-only. |
| GET | `/admin/assets?kind=&category=` | A | **Implemented.** The whole catalogue, including retired assets and a `builtin` flag. |
| PATCH | `/admin/assets/:id` | A | **Implemented.** Body `{ name?, category?, active? }` (at least one). Retire with `active: false`. 409 `name_taken` for a duplicate name within a kind. There is no create and no delete (see decision A52 and open question 34). |

Every state-changing admin endpoint writes an audit entry in the same transaction, and a request that changes nothing writes none. `/mod/log` (for moderators) shows only moderation decisions; role changes, suspensions and catalogue edits appear only in `/admin/audit`.

Suspension is admin-only for now; moving it to moderators is a one-line role change.

## Page-to-endpoint map

| Page | Calls |
|---|---|
| Editor (guest) | `GET /assets` only |
| Editor (user) | `GET /assets`, `GET/PUT /me/projects/:id`, `POST /me/images`, `POST …/submissions` |
| Gallery | `GET /gallery`, `GET /tags` |
| Gallery item | `GET /gallery/:id`, `GET …/comments`, like, comment, report endpoints |
| My Projects | `GET /me/projects`, `DELETE` |
| My Submissions and preview | `GET /me/submissions[/:id]`, `POST …/withdraw` |
| Moderation hub, Review | `GET /mod/…`, action endpoints |
| Admin pages | `GET/PUT /admin/…` |
| Any page (header) | `GET /me` |

## Cross-cutting rules

1. **One authorization layer** for role checks, ownership checks, and the `approved`-only filter.
2. **Rate limits** on login, registration, comments, reports, uploads (per user and per IP).
3. **Upload hardening:** whitelist MIME types, size and pixel limits (decompression bombs), re-encode, strip metadata, serve from a separate domain with strict `Content-Type`.
4. **Plain-text comments and titles**, escaped on output; no HTML accepted.
5. **Audit coverage:** every state-changing `/mod` and `/admin` endpoint writes an audit entry; assert this in tests.

## Open points
- **Snapshot trust:** see [Tech Stack](04-tech-stack.md); recommended resolution is client-rendered with server re-encoding.
- **Realtime:** polling is enough at first; SSE/WebSockets only for live queues or notifications.
- **OpenAPI:** define it from the Zod schemas if the API will be documented or consumed externally.
