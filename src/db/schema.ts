import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// ---------------------------------------------------------------- enums
export const userRole = pgEnum("user_role", ["user", "moderator", "admin"]);
export const assetKind = pgEnum("asset_kind", ["stamp", "effect", "frame"]);
export const submissionStatus = pgEnum("submission_status", [
  "pending",
  "approved",
  "rejected",
  "withdrawn",
  "unpublished",
]);
export const commentStatus = pgEnum("comment_status", ["visible", "removed"]);
export const reportCategory = pgEnum("report_category", [
  "spam",
  "inappropriate",
  "copyright",
  "other",
]);
export const reportStatus = pgEnum("report_status", ["open", "dismissed", "actioned"]);
export const moderationActionType = pgEnum("moderation_action_type", [
  "approve",
  "reject",
  "unpublish",
  "remove_comment",
  "dismiss_report",
  "suspend",
  "role_change",
  "lift_suspension",
  "asset_update",
]);
export const moderationTargetType = pgEnum("moderation_target_type", [
  "submission",
  "comment",
  "report",
  "user",
  "asset",
]);

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// ---------------------------------------------------------------- users
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique(),
    displayName: text("display_name").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    role: userRole("role").notNull().default("user"),
    createdAt: createdAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Set when the person proves they control `email` (verification link, or a completed password
    // reset). Cleared whenever the address changes.
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  },
  (t) => ({
    // Case-insensitive uniqueness, so "Admin" cannot impersonate "admin" and emails differing
    // only by case cannot create duplicate accounts. The app also normalises on write.
    emailLower: uniqueIndex("users_email_lower_idx").on(sql`lower(${t.email})`),
    displayNameLower: uniqueIndex("users_display_name_lower_idx").on(sql`lower(${t.displayName})`),
  }),
);

// Single-use, short-lived password reset tokens. Only the hash of the token is stored.
export const passwordResetTokens = pgTable(
  "password_reset_tokens",
  {
    id: text("id").primaryKey(), // sha256 of the emailed token
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => ({ userIdx: index("password_reset_tokens_user_idx").on(t.userId) }),
);

// Single-use, short-lived email verification tokens. Only the hash of the token is stored, along
// with the address it proves, so a link for an old address cannot verify a new one.
export const emailVerificationTokens = pgTable(
  "email_verification_tokens",
  {
    id: text("id").primaryKey(), // sha256 of the emailed token
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => ({ userIdx: index("email_verification_tokens_user_idx").on(t.userId) }),
);

// Not in the original ER diagram: required by the "database-backed sessions" decision (A10).
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(), // hash of the session token, never the raw token
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => ({ userIdx: index("sessions_user_idx").on(t.userId) }),
);

export const suspensions = pgTable(
  "suspensions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    imposedBy: uuid("imposed_by")
      .notNull()
      .references(() => users.id),
    reason: text("reason").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull().defaultNow(),
    endsAt: timestamp("ends_at", { withTimezone: true }), // null = indefinite
  },
  (t) => ({ userIdx: index("suspensions_user_idx").on(t.userId) }),
);

// --------------------------------------------------------------- images
export const storedImages = pgTable(
  "stored_images",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Who uploaded it. Drives access control and storage quotas; null for system assets.
    ownerId: uuid("owner_id").references(() => users.id),
    storageKey: text("storage_key").notNull().unique(),
    mimeType: text("mime_type").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    byteSize: integer("byte_size").notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => ({
    hashIdx: index("stored_images_hash_idx").on(t.contentHash),
    ownerIdx: index("stored_images_owner_idx").on(t.ownerId),
  }),
);

// --------------------------------------------------------------- assets
export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: assetKind("kind").notNull(),
    name: text("name").notNull(),
    category: text("category").notNull(),
    imageId: uuid("image_id").references(() => storedImages.id), // null for code-only effects
    paramsSchema: jsonb("params_schema"),
    active: boolean("active").notNull().default(true),
  },
  (t) => ({
    // Deactivate, never delete: old projects keep referring to retired assets.
    kindName: uniqueIndex("assets_kind_name_uniq").on(t.kind, sql`lower(${t.name})`),
    nameLength: check("assets_name_length", sql`char_length(${t.name}) between 1 and 40`),
    categoryLength: check("assets_category_length", sql`char_length(${t.category}) between 1 and 30`),
  }),
);

// ------------------------------------------------------------- projects
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    sourceImageId: uuid("source_image_id")
      .notNull()
      .references(() => storedImages.id),
    document: jsonb("document").notNull(), // validated by src/editor/document.ts
    schemaVersion: integer("schema_version").notNull().default(1),
    thumbnailId: uuid("thumbnail_id").references(() => storedImages.id),
    // Optimistic concurrency: incremented on every document save; clients send it as If-Match.
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ ownerIdx: index("projects_owner_idx").on(t.ownerId) }),
);

// ---------------------------------------------------------- submissions
export const submissions = pgTable(
  "submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(), // non-guessable; used in public URLs
    // A submission is an independent snapshot: deleting its project must not delete or block it.
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    snapshotImageId: uuid("snapshot_image_id")
      .notNull()
      .references(() => storedImages.id),
    // Small WebP used in gallery grids, so a page does not download full-size snapshots.
    thumbnailImageId: uuid("thumbnail_image_id").references(() => storedImages.id),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: submissionStatus("status").notNull().default("pending"),
    statusReason: text("status_reason"),
    decidedBy: uuid("decided_by").references(() => users.id),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    likeCount: integer("like_count").notNull().default(0),
    commentCount: integer("comment_count").notNull().default(0),
    // Advisory screening result: NULL = not screened, empty = nothing found, otherwise the
    // categories (e.g. "sexual") a moderator should look at. Never blocks a submission.
    scanFlags: text("scan_flags").array(),
  },
  (t) => ({
    // Self-review block (rule 1).
    noSelfReview: check(
      "submissions_no_self_review",
      sql`${t.decidedBy} IS NULL OR ${t.decidedBy} <> ${t.authorId}`,
    ),
    titleLength: check("submissions_title_length", sql`char_length(${t.title}) between 1 and 80`),
    descriptionLength: check("submissions_description_length", sql`char_length(${t.description}) <= 500`),
    statusIdx: index("submissions_status_idx").on(t.status, t.submittedAt),
    authorIdx: index("submissions_author_idx").on(t.authorId),
    // At most one submission awaiting review per project. Makes a double-submit harmless, and
    // is enforced by the database so two simultaneous requests cannot both succeed.
    onePendingPerProject: uniqueIndex("submissions_one_pending_per_project")
      .on(t.projectId)
      .where(sql`${t.status} = 'pending'`),
    // Serves the public gallery listing (approved only, newest first).
    galleryIdx: index("submissions_gallery_idx")
      .on(t.publishedAt, t.id)
      .where(sql`${t.status} = 'approved'`),
  }),
);

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull().unique(),
  },
  (t) => ({
    // Lowercase words joined by single hyphens, 2 to 24 characters.
    nameFormat: check(
      "tags_name_format",
      sql`${t.name} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${t.name}) between 2 and 24`,
    ),
  }),
);

export const submissionTags = pgTable(
  "submission_tags",
  {
    submissionId: uuid("submission_id")
      .notNull()
      .references(() => submissions.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id),
  },
  (t) => ({ pk: primaryKey({ columns: [t.submissionId, t.tagId] }) }),
);

// ------------------------------------------------------ social features
export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    submissionId: uuid("submission_id")
      .notNull()
      .references(() => submissions.id),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    parentId: uuid("parent_id").references((): AnyPgColumn => comments.id), // reserved for nesting
    body: text("body").notNull(),
    status: commentStatus("status").notNull().default("visible"),
    createdAt: createdAt(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    // Who removed it: the author (self-delete) or a moderator. Why a moderator did it is in the
    // moderation log. The body is kept for moderators' records but is never served once removed.
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (t) => ({
    submissionIdx: index("comments_submission_idx").on(t.submissionId, t.createdAt),
    bodyLength: check("comments_body_length", sql`char_length(${t.body}) between 1 and 1000`),
    removedConsistent: check(
      "comments_removed_consistent",
      sql`(${t.status} = 'removed') = (${t.removedAt} IS NOT NULL)`,
    ),
  }),
);

export const likes = pgTable(
  "likes",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    submissionId: uuid("submission_id")
      .notNull()
      .references(() => submissions.id),
    createdAt: createdAt(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.submissionId] }) }),
);

export const reports = pgTable(
  "reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reporterId: uuid("reporter_id")
      .notNull()
      .references(() => users.id),
    submissionId: uuid("submission_id").references(() => submissions.id),
    commentId: uuid("comment_id").references(() => comments.id),
    category: reportCategory("category").notNull(),
    note: text("note").notNull().default(""),
    status: reportStatus("status").notNull().default("open"),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => ({
    // Rule 3: exactly one target.
    oneTarget: check(
      "reports_exactly_one_target",
      sql`(${t.submissionId} IS NOT NULL)::int + (${t.commentId} IS NOT NULL)::int = 1`,
    ),
    // One report per reporter per target.
    uniqSubmission: unique("reports_reporter_submission_uniq").on(t.reporterId, t.submissionId),
    uniqComment: unique("reports_reporter_comment_uniq").on(t.reporterId, t.commentId),
    statusIdx: index("reports_status_idx").on(t.status, t.createdAt),
    noteLength: check("reports_note_length", sql`char_length(${t.note}) <= 500`),
    // A report is resolved exactly when it has a resolution time.
    resolvedConsistent: check(
      "reports_resolved_consistent",
      sql`(${t.status} = 'open') = (${t.resolvedAt} IS NULL)`,
    ),
  }),
);

// --------------------------------------------------------------- audit
// Append-only. target_id deliberately has no FK so entries outlive their targets.
export const moderationActions = pgTable(
  "moderation_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    action: moderationActionType("action").notNull(),
    targetType: moderationTargetType("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    reportId: uuid("report_id").references(() => reports.id),
    reason: text("reason"),
    beforeAfter: jsonb("before_after"),
    createdAt: createdAt(),
  },
  (t) => ({
    targetIdx: index("moderation_actions_target_idx").on(t.targetType, t.targetId),
    actorIdx: index("moderation_actions_actor_idx").on(t.actorId, t.createdAt),
  }),
);
