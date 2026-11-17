# 4. Tech Stack

Status: **recommended, not yet confirmed.** Optimised for a small team, one language across the stack, and an editor that is most of the product.

## Recommended stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript everywhere | One language for editor, API, shared types and document schema |
| App framework | Next.js (App Router), React | Server-rendered gallery (fast, shareable) and a client-heavy editor in one deployable |
| Editor canvas | Konva (`react-konva`) | Layers, transforms, built-in filters, exports PNG/WebP via `toBlob` |
| Editor state | Zustand plus command-based undo/redo | Document is plain JSON, matching `PROJECT.document` |
| Guest persistence | IndexedDB (`idb` or Dexie) | Survives reloads and the sign-in handoff; `localStorage` is too small |
| API | Next.js route handlers implementing `/api/v1`, validated with Zod | Zod schemas can later generate OpenAPI |
| Database | PostgreSQL | Relational fit: check constraints, composite keys, transactional audit writes |
| ORM / migrations | Drizzle (or Prisma) | Typed queries, versioned migrations |
| Image processing | sharp (server) | Re-encode, strip EXIF, enforce dimensions, thumbnails |
| File storage | S3-compatible (S3 or R2; local dev store TBD, since the `minio/minio` Docker image is no longer published) behind a CDN on a separate domain | Holds `STORED_IMAGE` blobs |
| Auth | Database-backed sessions, argon2id; own implementation or Auth.js | Revocable sessions for suspensions and role changes |
| Email | Transactional provider (Resend, Postmark, SES) | Password reset, verification |
| Rate limiting | Redis-compatible store (Upstash or Redis) | Login, comments, reports, uploads |
| Testing | Vitest, Playwright | Playwright can drive the guest handoff and moderation flow |
| Hosting | Containers: app service plus managed Postgres, object storage, Redis | Cloud-agnostic |

## Key decisions

1. **Konva, with effects behind an interface.** Each effect is `{ id, params_schema, apply }`, mapping onto the `ASSET` catalogue. Heavy effects can move to PixiJS or WebGL later without touching the rest. Alternatives: Fabric.js (similar), raw Canvas/WebGL (more work for little benefit now).
2. **Snapshots are client-rendered, server re-encoded.**
   - The client already renders for Download.
   - A human moderator approves the exact pixels that get published, so the snapshot is the thing under review; a dishonest client document doesn't matter.
   - The real risk is a malicious file. The server sniffs the true MIME type, enforces pixel and byte limits, decodes and re-encodes with sharp (also stripping metadata), and stores the re-encoded file.
   - Server-side rendering would need the effects engine on the server, with drift risk, for no safety gain. Konva runs on Node if verification is wanted later.
3. **Modular monolith.** One Next.js codebase with modules `auth`, `projects`, `gallery`, `moderation`, `admin`. The authorization layer and the `approved`-only query are shared.
4. **Database-backed sessions over JWTs.** Suspensions and role changes take effect immediately.
5. **Server-proxied uploads for v1.** Nothing unvalidated lands in the serving bucket. Cap about 10 MB. Presigned uploads into a quarantine bucket are the upgrade path.
6. **Inline processing at first.** Add a job queue (BullMQ or pg-boss) when slow work appears.

## Deferred, with triggers

| Add later | Trigger |
|---|---|
| Job queue | Slow or retryable work appears |
| Automated image scanning (NSFW, CSAM hash matching) as a moderator pre-filter | Submission volume outgrows manual review. Address before public launch: hosting user images carries legal reporting duties in many jurisdictions. |
| Notifications and email digests | Decision to add notifications |
| Search (Postgres full-text first) | Tag filters stop being enough |
| CDN image variants | Gallery load time becomes a problem |
| Social login | Sign-up friction shows in the numbers |

## Risks

1. **Editor performance on phones:** large canvases can exhaust memory. Cap upload dimensions (e.g. 4096 px), edit a scaled copy, apply full resolution only on export.
2. **Undo history size:** store commands or small diffs, never full image copies.
3. **Guest storage eviction:** warn that guest work is device-only until sign-in or download.
4. **Copyright:** the `copyright` report category and a documented takedown process are part of the product.
5. **Moderator bottleneck:** show queue age on the hub and track time-to-decision from the start.

## Questions that would adjust this

- Hosting constraints (required cloud, region, or on-premises)?
- Team experience: if another ecosystem is stronger, the architecture carries over; the editor stays TypeScript in the browser.
- Scale expectations beyond many thousands of users?
