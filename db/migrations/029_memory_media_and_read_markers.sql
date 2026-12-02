-- Migration 029: Private memory media asset linkage & per-user memory view markers
-- Preserves all existing memories and patient_media_assets records cleanly.

ALTER TABLE memories
  ADD COLUMN IF NOT EXISTS media_asset_id UUID NULL REFERENCES patient_media_assets(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_memories_patient_created_id
  ON memories (patient_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_memories_assoc_person
  ON memories (patient_id, associated_person_id)
  WHERE associated_person_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS memory_view_markers (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, patient_id)
);

CREATE INDEX IF NOT EXISTS idx_memory_view_markers_patient
  ON memory_view_markers (patient_id, user_id);
