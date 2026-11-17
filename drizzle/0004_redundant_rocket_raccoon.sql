ALTER TABLE "comments" ADD COLUMN "removed_by" uuid;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_body_length" CHECK (char_length("comments"."body") between 1 and 1000);--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_removed_consistent" CHECK (("comments"."status" = 'removed') = ("comments"."removed_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_note_length" CHECK (char_length("reports"."note") <= 500);--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_resolved_consistent" CHECK (("reports"."status" = 'open') = ("reports"."resolved_at" IS NULL));