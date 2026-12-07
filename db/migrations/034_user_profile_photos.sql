-- Migration 034: Durable private user profile photos
-- Stores uploaded profile photos durably in S3 or PostgreSQL BYTEA
-- and serves them through authorized API endpoints instead of ephemeral /uploads disk.

CREATE TABLE IF NOT EXISTS user_profile_photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_backend VARCHAR(16) NOT NULL CHECK (storage_backend IN ('POSTGRES', 'S3')),
  storage_key TEXT NOT NULL,
  mime_type VARCHAR(64) NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 VARCHAR(64) NOT NULL,
  content_bytes BYTEA NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_user_profile_photos_user_active
  ON user_profile_photos (user_id, created_at DESC)
  WHERE deleted_at IS NULL;
