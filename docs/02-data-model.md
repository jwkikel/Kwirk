# 2. Data Model

Assumptions: comments are flat (nullable `parent_id` reserved for nesting); report categories are a fixed list; no appeals (resubmission creates a new Submission); no Notification entity yet.

## ER diagram

```mermaid
erDiagram
    USER ||--o{ PROJECT : owns
    USER ||--o{ SUBMISSION : authors
    USER ||--o{ COMMENT : writes
    USER ||--o{ LIKE : gives
    USER ||--o{ REPORT : files
    USER ||--o{ MODERATION_ACTION : performs
    USER ||--o{ SUSPENSION : "subject of"

    PROJECT ||--o{ SUBMISSION : "submitted as"
    PROJECT }o--|| STORED_IMAGE : "source image"
    PROJECT }o--o{ ASSET : "uses (via document)"

    SUBMISSION }o--|| STORED_IMAGE : "flattened snapshot"
    SUBMISSION ||--o{ COMMENT : has
    SUBMISSION ||--o{ LIKE : receives
    SUBMISSION ||--o{ REPORT : "target of"
    SUBMISSION }o--o{ TAG : tagged

    COMMENT ||--o{ REPORT : "target of"
    COMMENT }o--o| COMMENT : "reply to (later)"

    REPORT ||--o{ MODERATION_ACTION : "resolved by"

    USER {
        uuid id PK
        string email UK
        string display_name UK
        string password_hash
        enum role "user | moderator | admin"
        datetime created_at
        datetime deleted_at "soft delete"
    }
    PROJECT {
        uuid id PK
        uuid owner_id FK
        string name
        uuid source_image_id FK
        json document "layers, stamps, effects, transforms"
        int schema_version
        uuid thumbnail_id FK
        int version "optimistic concurrency; sent back as If-Match"
        datetime created_at
        datetime updated_at
    }
    ASSET {
        uuid id PK
        enum kind "stamp | effect | frame"
        string name
        string category
        uuid image_id FK "nullable: effects may be code only"
        json params_schema "for parameterised effects"
        bool active
    }
    STORED_IMAGE {
        uuid id PK
        uuid owner_id FK "uploader; drives access and quotas; null for system assets"
        string storage_key
        string mime_type
        int width
        int height
        int byte_size
        string content_hash
        datetime created_at
    }
    SUBMISSION {
        uuid id PK "non-guessable, used in URLs"
        uuid project_id FK "nullable; set to NULL when the project is deleted"
        uuid author_id FK
        uuid snapshot_image_id FK
        uuid thumbnail_image_id FK "480 px WebP for gallery grids"
        string title
        string description
        enum status "pending | approved | rejected | withdrawn | unpublished"
        string status_reason "shown to author"
        uuid decided_by FK "nullable, must differ from author"
        datetime submitted_at
        datetime decided_at
        datetime published_at
        int like_count "denormalised"
        int comment_count "denormalised"
    }
    TAG {
        uuid id PK
        string name UK
    }
    COMMENT {
        uuid id PK
        uuid submission_id FK
        uuid author_id FK
        uuid parent_id FK "nullable, reserved for nesting"
        string body
        enum status "visible | removed"
        datetime created_at
        datetime removed_at
        uuid removed_by FK "author (self-delete) or a moderator"
    }
    LIKE {
        uuid user_id PK, FK
        uuid submission_id PK, FK
        datetime created_at
    }
    REPORT {
        uuid id PK
        uuid reporter_id FK
        uuid submission_id FK "exactly one of these two"
        uuid comment_id FK "exactly one of these two"
        enum category "spam | inappropriate | copyright | other"
        string note
        enum status "open | dismissed | actioned"
        datetime created_at
        datetime resolved_at
    }
    MODERATION_ACTION {
        uuid id PK
        uuid actor_id FK
        enum action "approve | reject | unpublish | remove_comment | dismiss_report | suspend | role_change"
        enum target_type "submission | comment | report | user"
        uuid target_id "no FK, so the log outlives its targets"
        uuid report_id FK "nullable"
        string reason
        json before_after "e.g. old/new role"
        datetime created_at
    }
    SUSPENSION {
        uuid id PK
        uuid user_id FK
        uuid imposed_by FK
        string reason
        datetime starts_at
        datetime ends_at "null = indefinite"
    }
```

## Entity notes

**Users and roles.** Role is a single enum column on `USER`. The roles form a strict hierarchy, so a Role table and join would add no flexibility. Guest is not an entity. A role-permissions table only becomes worthwhile if permissions stop being hierarchical.

**Projects (editable) vs. Submissions (published).** The central modelling choice.
- `PROJECT.document` is one versioned JSON blob (layers, stamp positions, effect parameters). A normalised Layer table is possible but layers are always loaded and saved together. `PROJECT }o--o{ ASSET` is conceptual; derive "which projects use stamp X" from the JSON, or add a `PROJECT_ASSET` index table later.
- `SUBMISSION` points at a **rendered snapshot**, not the live project, so later project edits never alter what was approved. Resubmitting creates a new Submission.
- A Submission *is* the gallery item. "In the gallery" means `status = approved`. There is no separate GalleryItem entity.

**Guests have no rows.** Guest work lives in the browser (IndexedDB) and becomes a `PROJECT` on sign-in.

**Images.** `STORED_IMAGE` holds blob metadata for source uploads, thumbnails, stamp art, and snapshots. `content_hash` supports de-duplication and spotting re-uploads of previously rejected content.

**Assets.** The stamp and effect catalogue, managed by admins. `image_id` is nullable because effects like blur are code with parameters. `active` retires an asset without breaking old projects.

**Comments, likes, tags.** `LIKE` has a composite key (one like per user per item). `like_count` and `comment_count` are denormalised caches updated in the same transaction (under a row lock on the submission, so concurrent likes stay exact); `comment_count` counts visible comments only. Removed comments keep their row as tombstones: `removed_by` says whether the author or a moderator took it down (the reason is in the moderation log), the body is kept for moderators but never served, and a check constraint ties `status = 'removed'` to a `removed_at`. Comment bodies are limited to 1 to 1000 characters by the database; report notes to 500; and a report is open exactly when it has no `resolved_at`.

**Reports.** Two nullable foreign keys with a check constraint (exactly one set) rather than a generic `target_type`/`target_id`. Unique constraint on reporter and target prevents duplicates.

**Moderation and audit.** `MODERATION_ACTION` is an append-only log backing both the Moderation log and the Audit log. `target_id` has no FK so entries outlive targets. Never update or delete rows.

**Suspensions.** A separate table keeps history and allows temporary suspensions. A user is suspended if a row exists with now between `starts_at` and `ends_at`.

## State machines

- **Submission:** `pending → approved | rejected | withdrawn`; `approved → unpublished` (moderator, with reason). Other states are terminal.
- **Report:** `open → dismissed | actioned`. Targets an item or a comment.
- **Comment:** `visible → removed` (tombstone; record who removed it and why).
- **Like:** a unique user and item pair.

## Rules the schema cannot express (enforce in application code)

1. **Self-review block:** `decided_by ≠ author_id`.
2. **Status transitions** only as listed above, enforced in one place.
3. **Report target:** exactly one of `submission_id` and `comment_id` is set (use a DB check constraint).
4. **Public visibility:** every public read path filters `status = approved`, through one shared query or view.
5. **Role changes:** admin only, and each writes a `MODERATION_ACTION`.
6. **Account deletion:** soft delete, with a policy to anonymise or remove the user's approved submissions and comments.

## Open points
- **Project history:** add `PROJECT_VERSION` if you want saved versions or cross-session undo.
- **Notifications:** a `NOTIFICATION` table (user, type, target, read_at) can be added later without disturbing the above.
- **Storage size:** cap uploads and generate gallery thumbnails as extra `STORED_IMAGE` rows.
