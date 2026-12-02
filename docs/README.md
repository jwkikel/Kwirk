# Kwirk — Design Documentation

Kwirk is a simple website where users upload images, decorate them with flair (stamps, image effects, etc.), and optionally share them through a moderated public gallery.

This folder captures the design and operating documents. The application itself has since been built; the repository README describes its current state, and documents 6 and 7 cover running it.

## Documents

| # | Document | Contents |
|---|---|---|
| 1 | [Pages and Navigation](01-pages-and-navigation.md) | Roles, page inventory, transition model (diagram and table) |
| 2 | [Data Model](02-data-model.md) | ER diagram, entity notes, state machines, invariants |
| 3 | [API Surface](03-api-surface.md) | REST endpoints by resource, with required role and page mapping |
| 4 | [Tech Stack](04-tech-stack.md) | Recommended stack, key decisions, deferred items, risks |
| 5 | [Decisions and Open Questions](05-decisions-and-open-questions.md) | Decision log, assumptions, unresolved questions, suggested next steps |
| 6 | [Operations](06-operations.md) | Scheduling the maintenance job (cron, systemd, Kubernetes, cloud schedulers), checks and alerting; email deliverability (SPF, DKIM, DMARC, bounces, test and check tools); backups, restore drills and monitoring (logs, alerts, heartbeats) |
| 7 | [Deploying](07-deploying.md) | Step-by-step guide to running a pilot on one small server with Docker Compose: server setup, DNS, settings, first deploy, first admin, backups, day-to-day care, trade-offs, troubleshooting |

## Product summary

### Core features
- **User accounts:** save work, submit content to the gallery.
- **Guest mode:** upload, decorate, and download locally with no sign-in.
- **Moderation:** a special role approves submissions before they appear in the gallery.
- **Social features:** likes, comments, and reports.
- **Administration:** a separate Admin role manages users, roles, suspensions, and the asset catalogue.

### Scope decisions so far
- No remixing of gallery images (initially).
- Unapproved items are not reachable by direct link (initially).
- Admin and Moderator are separate roles.

### Roles

| Role | Capabilities |
|---|---|
| Guest | Edit and download locally, browse the gallery, read comments |
| User | Guest abilities, plus save projects, submit, like, comment, report |
| Moderator | User abilities, plus review queues, remove comments, unpublish items |
| Admin | Moderator abilities, plus user and role management, audit log, asset catalogue |

Roles form a hierarchy (Admin ⊃ Moderator ⊃ User ⊃ Guest). A guest is the absence of a session.

## Status

| Area | State |
|---|---|
| Pages and navigation | Designed |
| Data model | Designed |
| API surface | Designed |
| Tech stack | Recommended, not yet confirmed by the team |
| Implementation | Not started |
