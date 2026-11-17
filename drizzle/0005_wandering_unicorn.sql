ALTER TYPE "public"."moderation_action_type" ADD VALUE 'lift_suspension';--> statement-breakpoint
ALTER TYPE "public"."moderation_action_type" ADD VALUE 'asset_update';--> statement-breakpoint
ALTER TYPE "public"."moderation_target_type" ADD VALUE 'asset';--> statement-breakpoint
CREATE UNIQUE INDEX "assets_kind_name_uniq" ON "assets" USING btree ("kind",lower("name"));--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_name_length" CHECK (char_length("assets"."name") between 1 and 40);--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_category_length" CHECK (char_length("assets"."category") between 1 and 30);