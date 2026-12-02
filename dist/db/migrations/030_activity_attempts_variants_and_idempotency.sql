-- Migration 030: Extend voluntary activity_attempts with canonical activity types,
-- variant/activity identifiers, patient-owned idempotent session tracking, and lossless pagination index.
-- Preserves all historical PHOTO_MATCH, PUZZLE, and BREATHING_GUIDE rows cleanly.

ALTER TABLE activity_attempts
  DROP CONSTRAINT IF EXISTS chk_activity_type;

ALTER TABLE activity_attempts
  ALTER COLUMN activity_type TYPE VARCHAR(48);

ALTER TABLE activity_attempts
  ADD CONSTRAINT chk_activity_type CHECK (
    activity_type IN (
      'PHOTO_MATCH',
      'MEMORY_MATCH',
      'WORD_GAME',
      'PUZZLE',
      'GENTLE_MOVEMENT',
      'MUSIC_LISTEN',
      'QUIET_REFLECTION',
      'BREATHING_GUIDE'
    )
  );

ALTER TABLE activity_attempts
  ADD COLUMN IF NOT EXISTS activity_id VARCHAR(64) NULL,
  ADD COLUMN IF NOT EXISTS variant VARCHAR(64) NULL,
  ADD COLUMN IF NOT EXISTS client_session_id VARCHAR(128) NULL,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS recorded_by UUID NULL REFERENCES users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_activity_attempts_patient_session
  ON activity_attempts (patient_id, client_session_id)
  WHERE client_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_activity_attempts_patient_created_id
  ON activity_attempts (patient_id, created_at DESC, id DESC);
