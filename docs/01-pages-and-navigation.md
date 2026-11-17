# 1. Pages and Navigation

## Roles

| Role | Capabilities |
|---|---|
| **Guest** | Edit and download locally, browse the gallery, read comments |
| **User** | Everything a guest can do, plus save projects, submit, like, comment, report |
| **Moderator** | Everything a user can do, plus submission queue, report queue, comment removal, unpublishing |
| **Admin** | Everything a moderator can do, plus user and role management, suspensions, audit log |

Admin reuses the moderator pages and adds the user-management pages. Moderators cannot grant roles.

## Page inventory

### Public (anyone)
1. **Home**: pitch, "Start creating" call to action, gallery teaser, sign in/up links.
2. **Editor**: the core page. Upload an image, add stamps and effects, undo/redo, **Download**. Signed-in users also get **Save** and **Submit to gallery**. Entered from Home, the header, or My Projects/Submissions (no remix entry).
3. **Gallery**: approved items only; sort (newest, most liked), tag filter, pagination.
4. **Gallery item** (`/gallery/:id`): image, author, tags, **Like**, **Comments**, **Report**. Returns **404** unless the item is Approved.
5. **Sign in / Sign up**: includes password reset.
6. **Author profile** (optional): an author's approved items.
7. **Guidelines/Terms and Not found/Forbidden**: guidelines define what reports and rejections are judged against.

### Signed-in user
8. **My Projects**: saved drafts with thumbnails; open, rename, delete.
9. **My Submissions**: status (Pending, Approved, Rejected with reason), withdraw, edit and resubmit, and a **private preview** route (`/me/submissions/:id`) for items not yet public.
10. **Account settings**: profile, password, delete account.
11. **My Activity** (optional): own comments and likes.
12. **Submit dialog and Report dialog**: modals over the Editor and Gallery item, not pages.

### Moderator
13. **Moderation hub**: tabs for the Submission queue and Report queue, with counts.
14. **Review submission** (private route): approve, or reject (reason required).
15. **Review report**: reported item or comment in context. Actions: dismiss, remove comment, unpublish item, warn user (optional).
16. **Moderation log**: history of decisions (read-only; may be Admin-only at first).

### Admin
17. **User management**: search users, change roles, suspend or ban.
18. **Audit log**: all moderation and administrative actions, with filters.

The global header is role-aware: Home, Editor, Gallery for everyone; Projects, Submissions, Settings for users; Moderation for moderators and admins; Admin for admins only.

## Transition model

```mermaid
flowchart TD
    Home --> Editor
    Home --> Gallery
    Home --> Auth[Sign in / Sign up]

    Gallery --> Item["Gallery item (approved only)"]
    Item --> Gallery
    Item --> Profile[Author profile]
    Profile --> Item
    Item -->|like / comment| Item
    Item -->|guest likes/comments| Auth
    Auth -->|success, return to origin| Item
    Item -->|report| ReportModal{{Report dialog}}
    ReportModal -->|submit/cancel| Item

    Editor -->|download| Local[(Device file)]
    Editor -->|save, guest| Auth
    Auth -->|success, return to origin, draft kept| Editor
    Editor -->|save, user| Projects[My Projects]
    Editor -->|submit, user| SubmitModal{{Submit dialog}}
    SubmitModal -->|confirm| Submissions[My Submissions]
    SubmitModal -->|cancel| Editor

    Projects -->|open| Editor
    Projects <--> Submissions
    Submissions -->|edit and resubmit| Editor
    Submissions -->|pending/rejected| Preview[Private preview]
    Preview --> Submissions
    Submissions -->|approved| Item

    Hub[Moderation hub] --> SQ[Submission queue]
    Hub --> RQ[Report queue]
    SQ --> Review[Review submission]
    Review -->|approve/reject| SQ
    Review -->|approved| Item
    RQ --> RReview[Review report]
    RReview -->|dismiss / remove / unpublish| RQ
    RReview -->|view in context| Item
    Hub --> ModLog[Moderation log]

    AdminHome[Admin: users] --> UserDetail[User detail / roles]
    UserDetail --> AdminHome
    AdminHome --> Audit[Audit log]
    Audit -.->|links to| ModLog
```

## Transition table

| From | To | Trigger | Condition |
|---|---|---|---|
| Any | Home, Editor, Gallery | Header | Always |
| Any | Sign in | Header, or a gated action | Guest |
| Sign in | **Originating page** | Success | Return-to preserved, including the editor draft |
| Sign in | My Projects | Success | No origin |
| Editor | Sign in | Save or Submit | Guest |
| Editor | My Projects | Save | User |
| Editor | Submit dialog, then My Submissions | Submit | User, with a saved project |
| Gallery | Gallery item | Click a card | Always |
| Gallery item | Sign in, back to item | Like, comment, report | Guest |
| Gallery item | Report dialog, back to item | Report | User |
| Gallery item | Author profile | Click author | Optional |
| Gallery item | *(404)* | Direct URL | Item not Approved |
| My Submissions | Editor | Edit and resubmit | Status is Rejected or Approved |
| My Submissions | Private preview | View | Pending or Rejected, owner only |
| My Submissions | Gallery item | View | Approved |
| Header | Moderation hub | Link | Moderator or Admin; others get 403 |
| Moderation hub | Review submission / Review report | Click an item | Moderator or Admin |
| Review submission | Gallery item | View public page | Only after Approve |
| Review report | Gallery item | View in context | Moderator or Admin; unpublished items show the private preview |
| Header | Admin | Link | Admin only; others get 403 |
| User detail | *(role change)* | Edit role | Admin only |

## Design decisions

1. **Guest-to-account handoff is the most important transition.** A guest who clicks Save must not lose their work. Persist the draft locally (IndexedDB), go through sign-in, then restore it.
2. **Submission is a state machine, separate from the project.** See [Data Model](02-data-model.md).
3. **Submit sends a flattened snapshot.** What the moderator reviews and the gallery shows is a fixed rendered image.
4. **Rejection needs feedback.** The reason shown in My Submissions turns a dead end into an edit-and-resubmit loop.
5. **Server-side route guards** for all private, moderator, and admin pages.
6. **Unapproved items return 404, not 403**, so their existence does not leak.
7. **Comments are not pre-moderated.** Report-then-remove at first; rate limits and a curated word filter later. An auto-hide threshold (N distinct reports) is cheap to add later.
8. **Report abuse controls:** store the reporter, rate limit, never reveal reporters to the item owner.
9. **Self-review is blocked:** a moderator cannot approve their own submissions.
10. **Suspended users** need defined effects: sign-in blocked, and a policy for their existing items and comments.
