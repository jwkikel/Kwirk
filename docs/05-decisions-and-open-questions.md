# 5. Decisions and Open Questions

## Decisions made by the product owner

| # | Decision | Effect |
|---|---|---|
| D1 | Support user accounts (save work, submit to gallery) | Projects, Submissions, My Projects/Submissions pages |
| D2 | Support guests: upload, decorate, download locally with no sign-in | Fully client-side editor; no server rows for guests |
| D3 | Moderation: a special role approves submissions before gallery display | Submission state machine, moderation queue |
| D4 | Social features: likes, comments, reports | Interaction on Gallery item; report queue for moderators |
| D5 | No remixing of gallery images (initially) | No Gallery item to Editor edge |
| D6 | Admin and Moderator are separate roles | Admin area, role hierarchy, audit log |
| D7 | Gallery items not directly linkable before approval (initially) | Public item URL 404s unless approved; separate private preview route |

## Design decisions made (assistant recommendations, pending confirmation)

| # | Decision | Rationale |
|---|---|---|
| A1 | Submission is separate from Project, and points at a rendered snapshot | Later edits never change what was approved |
| A2 | A Submission *is* the gallery item (`status = approved`) | No duplicate entity |
| A3 | Role is a single enum on `USER` | Roles are a strict hierarchy |
| A4 | Comments are post-moderated (report then remove) | Preserves conversation flow; images are the pre-moderated content |
| A5 | Moderation transitions are action endpoints, each writing an audit row | One place for validation and audit |
| A6 | Moderators cannot approve their own submissions | Prevents self-approval |
| A7 | Suspension is admin-only | Easy to widen later |
| A8 | Client-rendered snapshot with server re-encoding | See [Tech Stack](04-tech-stack.md) |
| A9 | Modular monolith in Next.js with Postgres | Small team, one language |
| A10 | Database-backed sessions | Immediate effect of suspensions and role changes |
| A11 | CSRF defence is a same-origin check plus `SameSite=Lax`, not a token | No client token plumbing; relies on browser-enforced headers. Implemented. |
| A12 | Fixed 30-day sessions, no sliding expiry; only the token's hash is stored | Cookies cannot be refreshed from server components; a database leak yields no usable tokens |
| A13 | Passwords: argon2id, 10 to 128 characters, length over composition rules | Matches current NIST guidance; the maximum bounds hashing cost |
| A14 | Email and display name are unique case-insensitively; reserved names blocked | Prevents impersonation such as `Admin` vs `admin` |
| A15 | Account deletion is a soft delete that anonymises the row; the last admin cannot delete themselves | Comments and submissions keep a valid author reference |
| A16 | Login and reset responses do not reveal whether an email exists; registration does (`email_taken`) | Standard usability trade-off; registration is rate limited |
| A17 | Rate limiting is shared through Redis when `REDIS_URL` is set (a sliding window in one atomic Lua script, keys hashed), and per process otherwise. If Redis is unreachable it falls back to per-process limits rather than failing open or refusing requests. *(Updated in the production-readiness pass; see A57.)* | Limits hold across several instances; an outage degrades them instead of disabling them |
| A18 | Emails (verification and reset links) go to the server console in development; production sends through any SMTP server (`SMTP_URL`) and refuses to start without one. *(Updated; see A56.)* | Fails loudly rather than dropping or logging links |
| A19 | Uploaded images are treated as hostile: the format is decoded from the bytes, only PNG/JPEG/WebP are accepted, pixels are decoded and re-encoded, and a 64-megapixel decode budget refuses decompression bombs | The claimed type and filename are ignored; re-encoding drops EXIF/GPS and appended payloads. Verified with hostile-input tests. |
| A20 | Image bytes sit behind a storage interface; local disk is the only driver so far | Swapping in an S3-compatible driver touches one file |
| A21 | Images are served through an access-checked API route, not public URLs | Source images and thumbnails are private; only approved snapshots become public |
| A22 | Moderators can read submission snapshots, not other users' private images | Least privilege for the review workflow |
| A23 | Projects use an integer `version` as a compare-and-set token (`If-Match`), required on save | Two tabs can never silently overwrite each other; timestamps lost precision between Postgres and JavaScript |
| A24 | A submission's `project_id` is nullable and set to NULL when its project is deleted | A published snapshot is independent of the live project, so deleting a project must neither fail nor remove it |
| A25 | Deleting a project is blocked only while a submission is pending | A moderator is never left reviewing something already pulled |
| A26 | One pending submission per project, enforced by a partial unique index, plus a cap of 10 pending per user | A double-click or two simultaneous requests cannot create duplicates; the loser's images are cleaned up. The queue stays bounded. |
| A27 | Every public read goes through one rule, `publiclyVisible()` (approved **and** has a publication time) | One place to get visibility right; verified by deliberately breaking it and watching the tests fail |
| A28 | The gallery uses keyset (cursor) pagination on (sort key, time, id); the author's private list uses limit/offset | Public pages stay stable and tie-safe as work is published; the private list is small |
| A29 | Each submission stores a separate small WebP thumbnail | A grid page does not download full-size (up to 4096 px) snapshots |
| A30 | Author profiles exist only for people with approved work | A profile URL cannot be used to discover who has an account |
| A31 | The submit request uploads the rendered image itself, sized to fit the limit (PNG, then WebP, then smaller) | What is reviewed is exactly what is published; large photos cannot exceed the upload cap |
| A32 | Tags are normalised server-side (lowercase, hyphens, 2–24 characters, max 5), and public tag counts only include approved work | Tags are consistent, and private work never leaks through tag listings |
| A33 | The editor's save state stays "Saving…" until the preview image uploads, and sign-out does a full page load and deletes the on-device draft | Leaving the page right after "saved" never loses the preview; the next person on a shared computer inherits none of the previous user's work |
| A34 | A moderation decision is one transaction: a conditional `UPDATE … WHERE status = <expected>` plus an append-only `moderation_actions` row | A decision racing a withdrawal or another moderator changes nothing and returns 409; the status can never change without a log entry (tested by forcing the audit insert to fail) |
| A35 | Moderators and admins cannot approve or reject their own submissions (403 `self_review`, backed by the DB check); they can withdraw their own, and can unpublish their own approved work | Prevents self-approval without trapping a moderator's own work |
| A36 | Reject and unpublish require a reason (plain text, up to 500 characters), shown to the author | Authors always learn why; a decision without an explanation is never recorded |
| A37 | Reject and unpublish are final: the author edits and resubmits. Unpublish leaves `decided_by` as the original approver; the audit row says who pulled it | No un-reject or re-approve paths to secure; the audit log is the history |
| A38 | After a decision the reviewer stays on the page with a "next waiting submission" link (oldest pending they are allowed to review), rather than being auto-advanced | The outcome stays visible; the link still keeps the queue moving |
| A39 | Image bytes use the same visibility rule as pages: approved **and** published | One rule for pages, API and image bytes; an approved row with no publication time is not public anywhere |
| A40 | Likes, comments and reports only work on publicly visible work; everything else is a plain 404 | The social endpoints cannot be used to probe for unapproved submissions |
| A41 | Like and comment counts are maintained in the same transaction as the change, under a row lock on the submission; likes use `ON CONFLICT DO NOTHING`, comment removal is a conditional update | Counts stay exact under concurrent clicks and double deletes (tested with parallel requests) |
| A42 | Comments are plain text (1 to 1000 characters), rendered as text; removed comments become tombstones whose text is never served; the author is never exposed by id | Comments are post-moderated (A4), so the conversation keeps its shape while abusive text is gone |
| A43 | A tombstone says whether the author or a moderator removed it; the moderator's reason lives in the moderation log, not on the comment | Visitors learn what happened without a reason being broadcast |
| A44 | A moderator acting on a report (unpublish or remove) settles **every** open report on that target in the same transaction; an author deleting their own reported comment settles its reports as dismissed, with no log entry | No stale reports linger in the queue, and a log entry always means a moderator acted |
| A45 | The report action's effect must fit the target (comment reports remove comments, submission reports unpublish) and needs a reason | A mismatched request is a 422, not a surprising action |
| A46 | One report per reporter per target, enforced by unique constraints; reports can be filed only on visible comments and public work | Duplicate and probing reports are refused, even when simultaneous |
| A47 | Suspended users cannot like, comment or report, but can delete their own comments | Suspension blocks new activity without trapping someone's own words |
| A48 | Admins cannot change their own role or suspend themselves, and the last admin cannot be demoted or delete their account | No accidental lockout; another admin must act on you |
| A49 | Anything that can reduce the number of admins (a demotion or an account deletion) runs under one database advisory lock | Two admins demoting each other, or one deleting themselves while another is demoted, cannot leave the site with none (tested by repeated simultaneous attempts) |
| A50 | One active suspension per user (serialised by a row lock); lifting ends it now and keeps the row as history; "active" is judged by the database clock | Racing suspends and racing lifts each record once, and clock differences between Node and Postgres cannot matter |
| A51 | Every admin action writes an audit row in the same transaction; a request that changes nothing records nothing; moderators' log shows moderation decisions only | The audit trail is complete and trustworthy, and admin business (roles, suspensions) is not exposed to moderators |
| A52 | The asset catalogue mirrors the built-in stamps and effects under their fixed ids; admins rename, recategorise, retire and restore them, and never delete | Old projects keep working; the editor hides retired assets from its palette but keeps an applied effect visible so it can be switched off |
| A53 | The editor reads `GET /assets` on load and fails open (everything is offered if the list is missing or empty) | A catalogue problem can never take the editing tools away |
| A54 | Email verification links are single-use, expire after 24 hours, are stored only as a hash, and are bound to the address they were sent to; opening the link only shows a button, and pressing it (a POST) confirms | Mail scanners and link previews open links automatically and must not use the token up; changing the address invalidates old links |
| A55 | Unverified accounts can use the editor and their own projects, but cannot submit, comment, like, or report (403 `email_unverified`, checked in one place). Changing the email clears verification; completing a password reset sets it | Public-facing activity needs a reachable address; private use doesn't |
| A56 | Email goes out through SMTP (nodemailer), so the provider is configuration only. A failed send never fails registration, but an explicit resend reports 503 | No lock-in to a vendor; the user is told when a resend didn't go out |
| A57 | The rate limiter's Redis keys are hashes (an email or address is never stored), and the Redis connection is shared by all limiters | Privacy of limiter data; no connection or listener leak (found and fixed during testing) |
| A58 | The S3 driver treats only "no such key" as a missing image: a missing bucket, bad credentials, or an unreachable server are errors. The bucket must be private; images are only ever served through the access-checked route. `IMAGE_STORAGE=s3` selects it | A misconfiguration is loud, not "every image has vanished"; unapproved work can't be reached by a bucket URL |
| A59 | The client address for rate limiting is the entry `TRUSTED_PROXY_HOPS` places from the right of `X-Forwarded-For` (default 1; 0 ignores the header) | Only what our own proxies appended is trusted, so a client cannot dodge limits by prepending addresses |
| A60 | In production the server checks its configuration at startup and exits with a list of everything wrong (https `APP_URL`, SMTP, database, S3 settings when selected); it warns about per-process limits, local image storage, and a missing maintenance secret | A bad deploy fails at once and obviously, instead of failing on a user's request |
| A61 | Housekeeping (orphaned uploads, expired sessions, spent tokens) is a protected endpoint, `POST /api/v1/internal/maintenance`, called by an external scheduler with a bearer secret. A database advisory lock stops overlapping runs. With no (or a short) secret it does not exist | Works the same on one server or many; no in-process timers to duplicate |
| A62 | Every response carries a Content-Security-Policy (same-origin only, no framing, no plugins, no eval), plus `nosniff`, `X-Frame-Options`, a referrer policy, a permissions policy, and HSTS in production. Image bytes keep their own stricter `default-src 'none'; sandbox` policy. (`Cross-Origin-Opener-Policy` was tried and dropped: the app opens no popups, and it made browser-driven tests flaky by forcing a browsing-context swap on first navigation.) Zod's JIT is switched off in the browser because it probes for `eval` | The policy is verified against the real app (browsing, editing, exporting) with no violations; a first draft of the policy caught the eval probe |
| A63 | An image-scanning hook runs on the sanitised bytes of every save, before anything is stored, and fails closed. No scanner is bundled | The operator chooses the service and takes on the legal duties; nothing can bypass the hook |
| A64 | The database handle connects on first use, not on import | `next build` (and the Docker build) works without a database |
| A67 | The product name is a placeholder and is defined once, in `src/lib/brand.ts` (`SITE_NAME`, `SITE_TAGLINE`, and a derived `SITE_SLUG`). Page titles use a layout template (pages name only themselves), and emails, the policies, the download filename and the reserved display name read the constant; a test fails if the name is typed anywhere else in the app. The reserved display name compares with punctuation ignored. Internal identifiers (the guest drafts' browser database, lock keys, database and Compose names) deliberately keep the old slug | The owner has not chosen the real name yet (a variant of "quirk", depending on the domain). A rename should be one line plus settings, and must not orphan guests' saved drafts or a server's data volumes |
| A66 | The pilot runs on **one small Linux server with Docker Compose** (`deploy/`, guide in [07](07-deploying.md)): the app, Postgres, Caddy for HTTPS (automatic certificates), an hourly maintenance container, and a daily restic backup of the database and images to an off-site bucket. Images stay on the server's disk (`IMAGE_STORAGE=local`); no Redis. The image is built on the operator's PC and shipped over SSH (`deploy/ship.ps1`), so the server needs no Git access, registry or build tools | The owner wants the simplest thing to deploy and maintain for a low-traffic pilot. Fewest moving parts; everything is in one folder, and every part (stack, backup, restore) was exercised locally. Costs: one server means downtime on deploys and outages, and a day of uploads could be lost between backups |
| A65 | Deleting an account erases the person's content, not just their profile: projects, images (and files), submissions in any status, comments, likes, and others' comments, likes and reports on those submissions. The moderation log, suspension history and reports they filed about others' work stay, tied only to the anonymised account. Maintenance also sweeps content that races a deletion | Published work must not outlive its author's account; the audit trail must outlive its subjects |

## Assumptions used in the model

- Comments are flat (nullable `parent_id` reserved for nesting).
- Report categories are a fixed list: spam, inappropriate, copyright, other.
- No appeals; a rejected user edits and resubmits.
- No notifications in v1 (My Submissions is where users see outcomes).

## Open questions

### Product
1. **Notifications:** should users hear about approvals, rejections, and comments? Would add a Notifications page and table.
2. **Comment replies:** flat, or nested threads?
3. **Appeals:** can a rejected user dispute a decision?
4. **Moderator suspension powers:** admin-only, or also moderators?
5. **Suspended or deleted users:** what happens to their approved items and comments (keep, anonymise, hide)?
6. **Moderation log visibility:** all moderators, or admin only?
7. **Project history:** saved versions or cross-session undo (`PROJECT_VERSION`)?

### Technical
8. **Hosting constraints:** required cloud, region, or on-premises?
9. **Team experience:** does it match TypeScript, Next.js, and Postgres?
10. **Expected scale:** the design suits many thousands of users; far more needs revisiting caching and storage.
11. **Automated content scanning:** needed before public launch? Legal reporting duties for user-hosted images vary by jurisdiction and should be reviewed. (The hook exists; see question 40.)
12. ~~Email verification~~ **Done** (A54, A55). Notifications and moderator contact can now rely on a confirmed address. Still open: an unverified account can sit unused forever; there is no clean-up of never-verified accounts.
13. ~~Mail provider~~ **Chosen by configuration**: any SMTP service (SES, Postmark, Resend, SendGrid...). The operator picks one and sets `SMTP_URL` and `MAIL_FROM` (see question 43 for deliverability).
14. ~~Client IP trust~~ **Configurable** (A59): set `TRUSTED_PROXY_HOPS` to the number of proxies in front of the app, and make sure the outermost one appends the real client address.
15. ~~Object storage~~ **Driver built and tested** (A58) against an S3-compatible server. The operator must pick a real service (S3, R2, B2, Garage...), create a private bucket, and set the `S3_*` variables. The compose file's `s3` service is a test double only.
16. ~~Orphan cleanup not scheduled~~ **Built, needs scheduling by the operator** (A61): call the maintenance endpoint about hourly (see question 39).
17. **Automatic autosave for projects:** saving is explicit (Save button, with an unsaved-changes warning). Autosaving to the server is possible on top of the version check, but raises the volume of writes.
18. **Image scanning:** uploads are sanitised but not scanned for abusive content. Open question 11 applies directly now that users can store images. (Hook only; see question 40.)
19. **Moderators are made with `npm run user:set-role`.** An admin UI for roles comes with the admin phase.
20. **The guidelines text is drafted but not legally reviewed.** `/guidelines` covers rules, ownership and display permission, review and screening, comments and reports, copyright takedowns, and enforcement. The owner accepted the wording, the takedown process and the permission clause. Still open: set `CONTACT_EMAIL` so copyright notices and appeals have an address (until then the page points to the Report button only), confirm that suspended users are told why (the page promises it), and have a lawyer read it before a public launch.
21. **Tag autocomplete has no UI yet.** `GET /tags` works; the submit dialog takes free-text tags.
22. **Rejected and withdrawn images are kept** (the author can still preview them) and count against the 200 MB storage quota. Decide a retention policy, for example deleting them after N days.
23. **Gallery responses are `no-store`.** Short public caching would help at scale, at the cost of an unpublished item lingering for that long.
24. **Likes and comments are public, with counts on cards and item pages.** Who liked something is not shown. Replies, edits, and comment reactions are not built (question 2).
25. **Unpublished images can linger in caches.** Approved images are served `public, max-age=3600`, so a browser or CDN that already has one may keep showing it for up to an hour after an unpublish (the URL itself returns 404 immediately). Shorten the lifetime, or purge the CDN on unpublish, if takedowns must be instant (for example for legal removals).
26. **No notifications for decisions.** Authors see outcomes on My Submissions only (see question 1).
27. **Queue fairness and load.** The queue is oldest-first with no claiming or assignment, so two moderators can open the same item (the second to decide gets a clear conflict message). Add "claim" or assignment if the team grows.
28. **The moderation log is visible to all moderators** (question 6 is still open for the admin-only alternative).
29. **No appeal or reopen path** (question 3): a rejected author must resubmit, which creates a new submission.
30. **Removed comment text is retained in the database** (for moderators and any legal need) but never served. Decide a retention period, and whether account deletion should scrub a user's comment text.
31. **Comments are not rate-limited per target or checked for repeats.** Only a per-user hourly cap (30) exists; add duplicate detection if spam appears. Likewise nothing stops a user liking their own work.
32. **Reports show no history to the reporter**, and reporters are not told the outcome (see question 1, notifications). Repeated bad-faith reporting is not tracked.
33. **Likes and comments stay when work is unpublished** (hidden from public views; counts are kept on the row). If a takedown is later reversed they would reappear, but there is no un-unpublish path today (see A37).
34. **Admins cannot add new stamps or effects yet.** Stamps are emoji glyphs and effects are code, both defined in the editor, so a catalogue row alone can't create one. Adding image stamps needs the document format and canvas to support image layers, plus an upload path for assets (the `assets.image_id` column is ready).
35. **Suspensions don't end existing sessions** and don't hide a user's work. They block new writes only. Decide whether a suspension should also hide the user's public content (question 5).
36. **No admin action to delete or anonymise a user, reset a password, or revoke sessions.** Only role and suspension controls exist. The `user:set-role` script remains the way to create the first admin.
37. **Suspending an admin is allowed** (only yourself is blocked). If every other admin were suspended the site would keep working but nobody could administer writes; consider a rule if the admin team grows.
38. **The audit log has no export or retention policy,** and the full list is only paged, not searchable by reason text.
39. **The maintenance job must be scheduled by whoever deploys.** Set `CRON_SECRET` (24+ characters) on the server and have a scheduler call the endpoint about hourly. Ready to use: `scripts/run-maintenance.mjs` (`npm run maintenance`, retries and clear errors), with recipes for cron, systemd, Kubernetes and cloud schedulers in [06](06-operations.md). GitHub Actions is not an option for this repository (Actions is disabled by policy on the owner's account, and the setting cannot be changed from the repository). What is left is the operator's: choose where the site and its scheduler run, set `CRON_SECRET` on both, and make sure a failed run reaches a person. In the single-server setup ([07](07-deploying.md), A66) the stack runs the job itself in a `maintenance` container, so only the heartbeat URL is left to set. Until then orphaned uploads, expired rows and late-arriving content of deleted accounts accumulate (the server warns at startup).
40. **Content screening is advisory only, and there is no illegal-imagery matching.** Setting `OPENAI_API_KEY` screens each submission's image with OpenAI's free moderation endpoint (`src/modules/images/openai-moderation.ts`). Flagged categories show to moderators and move the submission to the top of the queue; nothing is blocked or rejected automatically, and an OpenAI outage leaves the submission unflagged (fails open). Images are sent to OpenAI, so the privacy policy must say so. Still open before a public launch: hash matching for illegal imagery (PhotoDNA or Cloudflare's CSAM tool) and the reporting duties that come with hosting user images. The blocking hook in `scan.ts` (fails closed) remains available for that.
41. **A nonce-based Content-Security-Policy** would drop `'unsafe-inline'` for scripts. It needs a `proxy.ts` that issues a nonce per request and makes every page dynamically rendered. The current policy already blocks other origins, framing, plugins, and eval.
42. **Local test doubles:** the compose `s3` (adobe/s3mock) and Redis are for development and CI. The S3 driver is tested against that mock, so try it once against the real service before launch (path-style versus virtual-hosted addressing and checksum behaviour differ between providers; both are configurable). Not needed for the single-server pilot (A66 keeps images on local disk); it matters if you later move to S3 storage.
43. **Email deliverability is the operator's job, with a guide and tools.** [06](06-operations.md) ("Email deliverability") walks through the provider, SPF, DKIM, DMARC (rolled out from `p=none`), bounce and complaint monitoring, and a launch checklist. `npm run mail:check -- <domain> --selector <s>` verifies the DNS records and `npm run mail:test -- <address>` sends a real test message. Production now refuses to start if `MAIL_FROM` has no real domain. Still the operator's: choose the provider, publish the records (usually another team owns the DNS), and watch bounce and complaint rates. The application does not process bounces (it relies on the provider's suppression list) and limits password-reset mail per client address, not per target mailbox.
44. **Registration still reveals whether an email is taken** (`email_taken`, A16), which allows probing for accounts (rate limited per address). Hiding it would mean a "check your email" flow for sign-up, now that verification exists.
46. **Account deletion erases the person's content (decided and built, A65).** `deleteAccount` anonymises the profile, ends sessions, clears reset and verification tokens, and erases the person's projects, uploaded images (rows and files), submissions in any status (so published work leaves the gallery), comments and likes, plus other people's comments, likes and reports attached to those submissions (`src/modules/auth/erase.ts`). Counters on other people's work are corrected. Deliberately kept: the moderation log and suspension history (they refer to the anonymised account; log entries that pointed at an erased report keep their text but lose the link), and reports the person filed about other people's work. A request that was already running when the deletion happened could create content afterwards, so the maintenance job also erases content owned by deleted accounts (`erasedLeftovers`). The privacy policy says all of this. Still open: the policy needs the operator's identity and a contact address (`CONTACT_EMAIL`) for privacy requests, a statement of how long backups are kept (the policy says copies leave backups when they expire), and a legal read, like the guidelines (question 20). The deletion is immediate and cannot be undone; a grace period would need a "pending deletion" state.

45. **Backups and monitoring: guide and tools built, setup is the operator's.** [06](06-operations.md) ("Backups", "Monitoring") covers what to back up (Postgres and image files, in step with each other), managed and self-managed options, the restore drill and a restore runbook, uptime probes, log alerts, a maintenance heartbeat, infrastructure and business signals, and launch checklists. Built for it: structured one-line JSON logs with events to alert on (`request_error` through Next.js's `onRequestError`, `api_error`, `health_check_failed`, `maintenance_failed`, `mail_failed`, `image_scanner_failed`, `redis_unavailable`; query strings, headers and database parameters are never logged), `npm run backup:verify` (checks a restored database and, with `--files`, a sample of image files), and an optional `MAINTENANCE_HEARTBEAT_URL` ping after each successful maintenance run. Still the operator's: choose and configure the backup, log, uptime and alerting services; run and time a restore drill; decide who is alerted when. Two links to the privacy policy: backup retention must not exceed what the policy promises (state the number there), and after any restore, accounts deleted since the backup must be deleted again. Still not covered: a staging environment, load testing, and secrets management beyond "use a secrets manager".

## Suggested next steps

1. Confirm or adjust the assumptions and open questions above.
2. Choose one of:
   - **Project plan:** phased roadmap, for example (a) guest editor MVP, (b) accounts and projects, (c) gallery, (d) moderation, (e) social features, (f) admin.
   - **Repository skeleton:** project scaffolding and schema migrations.
   - **OpenAPI spec:** formal definition of the API in [03-api-surface.md](03-api-surface.md).
3. Prototype the editor early. It is the highest-risk part (performance, effects, undo).
