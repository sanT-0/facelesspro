-- Add create-videos step to video_step enum
ALTER TYPE video_step ADD VALUE IF NOT EXISTS 'create-videos';
