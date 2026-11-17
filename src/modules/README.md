# Modules

Modular monolith (docs/04-tech-stack.md, decision 3). Route handlers in `src/app/api/v1/**`
stay thin: parse with Zod, call a module function, map errors to HTTP.

| Module | Owns | API area (docs/03-api-surface.md) |
|---|---|---|
| `auth` | Sessions, password hashing, registration, password reset | `/auth/*`, `/me` |
| `projects` | Projects, source image upload, thumbnails | `/me/projects`, `/me/images` |
| `gallery` | Submissions (owner side), public gallery, tags, likes, comments, reports | `/me/submissions`, `/gallery`, `/comments`, `/tags` |
| `moderation` | Queues, approve/reject/unpublish, report resolution | `/mod/*` |
| `admin` | Users, roles, suspensions, asset catalogue, audit log | `/admin/*` |

Rules every module follows:

1. Authorization goes through `src/lib/authz.ts`.
2. Submission status changes go through `src/lib/submission-state.ts`.
3. Public reads use one shared "approved only" query (to be added in `gallery`).
4. Every state-changing moderation or admin action writes a `moderation_actions` row in the same transaction.
