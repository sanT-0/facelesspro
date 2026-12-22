ALTER TYPE "public"."video_status" ADD VALUE IF NOT EXISTS 'cancelled';--> statement-breakpoint
ALTER TABLE "scene" ADD COLUMN IF NOT EXISTS "video_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "video" ADD COLUMN IF NOT EXISTS "timeline" jsonb;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scene_video_asset_id_asset_id_fk'
  ) THEN
    ALTER TABLE "scene" ADD CONSTRAINT "scene_video_asset_id_asset_id_fk" FOREIGN KEY ("video_asset_id") REFERENCES "public"."asset"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
