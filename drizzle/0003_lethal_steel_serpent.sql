ALTER TABLE "submissions" ADD COLUMN "thumbnail_image_id" uuid;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_thumbnail_image_id_stored_images_id_fk" FOREIGN KEY ("thumbnail_image_id") REFERENCES "public"."stored_images"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_one_pending_per_project" ON "submissions" USING btree ("project_id") WHERE "submissions"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "submissions_gallery_idx" ON "submissions" USING btree ("published_at","id") WHERE "submissions"."status" = 'approved';--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_title_length" CHECK (char_length("submissions"."title") between 1 and 80);--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_description_length" CHECK (char_length("submissions"."description") <= 500);--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_name_format" CHECK ("tags"."name" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("tags"."name") between 2 and 24);