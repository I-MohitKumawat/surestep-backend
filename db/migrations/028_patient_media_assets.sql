-- Migration 028: Private patient-scoped persistent media assets
-- Replaces ephemeral unauthenticated /uploads usage for routine instruction images.
-- Stores metadata for private S3 objects or durable BYTEA payloads in PostgreSQL.

CREATE TABLE IF NOT EXISTS patient_media_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  uploaded_by UUID NOT NULL REFERENCES users(id),
  scope VARCHAR(48) NOT NULL DEFAULT 'ROUTINE_INSTRUCTION',
  storage_backend VARCHAR(16) NOT NULL CHECK (storage_backend IN ('POSTGRES', 'S3')),
  storage_key TEXT NOT NULL,
  mime_type VARCHAR(64) NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 VARCHAR(64) NOT NULL,
  content_bytes BYTEA NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_patient_media_assets_patient_active
  ON patient_media_assets (patient_id, scope, created_at DESC)
  WHERE deleted_at IS NULL;
