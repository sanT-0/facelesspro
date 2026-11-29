-- Add video_asset_id to scene table for video clips
ALTER TABLE scene ADD COLUMN IF NOT EXISTS video_asset_id uuid REFERENCES asset(id) ON DELETE SET NULL;
