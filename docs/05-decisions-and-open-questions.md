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
| A17 | Rate limiting is in-memory and per process for now | Fine for one instance; swap in Redis behind the same interface before scaling out |
| A18 | Password reset emails go to the server console in development; production refuses to send until a provider is configured | Fails loudly rather than dropping or logging reset links |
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
| A32 | Tags are normalised server-side (lowercase, hyphens, 2â€“24 characters, max 5), and public tag counts only include approved work | Tags are consistent, and private work never leaks through tag listings |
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
11. **Automated content scanning:** needed before public launch? Legal reporting duties for user-hosted images vary by jurisdiction and should be reviewed.
12. **Email verification:** not implemented. Accounts can sign up with any address, and a typo'd address cannot receive a password reset. Needed before email is trusted for anything else (notifications, moderator contact).
13. **Mail provider:** which service sends reset emails in production (Resend, Postmark, SES)?
14. **Client IP trust:** rate limits key on `X-Forwarded-For`. The production edge proxy must overwrite that header, or clients can spoof it to dodge limits.
15. **Object storage for production:** only the local-disk driver exists. Pick an S3-compatible service and add a driver (`ImageStorage` in `src/modules/images/storage.ts`) before deploying to more than one server. `minio/minio` is no longer published on Docker Hub, so it is not an easy local stand-in.
16. **Orphan cleanup is not scheduled:** `pruneOrphanImages()` removes uploads never attached to anything (for example a closed tab mid-save), and is tested, but nothing runs it yet. It needs a scheduler (cron or the job queue).
17. **Automatic autosave for projects:** saving is explicit (Save button, with an unsaved-changes warning). Autosaving to the server is possible on top of the version check, but raises the volume of writes.
18. **Image scanning:** uploads are sanitised but not scanned for abusive content. Open question 11 applies directly now that users can store images.
19. **Moderators are made with `npm run user:set-role`.** An admin UI for roles comes with the admin phase.
20. **The guidelines text is a placeholder.** `/guidelines` has sensible baseline rules, but it needs real review (including copyright and takedown handling) before public launch.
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

## Suggested next steps

1. Confirm or adjust the assumptions and open questions above.
2. Choose one of:
   - **Project plan:** phased roadmap, for example (a) guest editor MVP, (b) accounts and projects, (c) gallery, (d) moderation, (e) social features, (f) admin.
   - **Repository skeleton:** project scaffolding and schema migrations.
   - **OpenAPI spec:** formal definition of the API in [03-api-surface.md](03-api-surface.md).
3. Prototype the editor early. It is the highest-risk part (performance, effects, undo).
