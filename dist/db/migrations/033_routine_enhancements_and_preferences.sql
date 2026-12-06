-- =============================================================================
-- Migration 033: Routine Enhancements, Completion History & Account Preferences
--
-- Additive, non-destructive & idempotent:
--   1. Adds users.suppress_early_routine_confirmation (DEFAULT FALSE).
--   2. Extends routine_definitions with ACTIVITY & CUSTOM categories,
--      category_label, linked_activity_id, is_optional, and schedule_timezone.
--      Enforces that MEDICATION routines cannot be marked optional.
--   3. Adds append-only routine_completion_events table with idempotent
--      (patient_id, event_type, client_op_id) uniqueness so completion + undo
--      operations preserve full audit history safely.
--   4. Backfills initial COMPLETED events for historical routine_completions.
-- =============================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS suppress_early_routine_confirmation BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE routine_definitions
  ADD COLUMN IF NOT EXISTS category_label VARCHAR(60) NULL,
  ADD COLUMN IF NOT EXISTS linked_activity_id VARCHAR(64) NULL,
  ADD COLUMN IF NOT EXISTS is_optional BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS schedule_timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_routine_category'
  ) THEN
    ALTER TABLE routine_definitions DROP CONSTRAINT chk_routine_category;
  END IF;

  ALTER TABLE routine_definitions
    ADD CONSTRAINT chk_routine_category CHECK (
      category IN ('MEDICATION', 'MEAL', 'EXERCISE', 'HYGIENE', 'APPOINTMENT', 'ACTIVITY', 'CUSTOM')
    );
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_routine_custom_category_label'
  ) THEN
    ALTER TABLE routine_definitions
      ADD CONSTRAINT chk_routine_custom_category_label CHECK (
        category <> 'CUSTOM'
        OR (category_label IS NOT NULL AND char_length(trim(category_label)) BETWEEN 2 AND 60)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_routine_medication_required'
  ) THEN
    ALTER TABLE routine_definitions
      ADD CONSTRAINT chk_routine_medication_required CHECK (
        category <> 'MEDICATION' OR is_optional = FALSE
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_routine_linked_activity_id'
  ) THEN
    ALTER TABLE routine_definitions
      ADD CONSTRAINT chk_routine_linked_activity_id CHECK (
        linked_activity_id IS NULL
        OR (category = 'ACTIVITY' AND linked_activity_id ~ '^[a-z0-9-]+$')
      );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS routine_completion_events (
  id                UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  occurrence_id     UUID         NOT NULL REFERENCES routine_occurrences(id) ON DELETE CASCADE,
  routine_id        UUID         NOT NULL REFERENCES routine_definitions(id) ON DELETE CASCADE,
  patient_id        UUID         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_type        VARCHAR(20)  NOT NULL CHECK (event_type IN ('COMPLETED', 'UNDONE')),
  actor_id          UUID         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  actor_role        VARCHAR(30)  NOT NULL,
  completion_source VARCHAR(30)  NULL CHECK (
    completion_source IS NULL
    OR completion_source IN ('PATIENT_SELF', 'CAREGIVER_ASSISTED', 'FAMILY')
  ),
  reason            TEXT         NULL,
  client_op_id      VARCHAR(128) NULL,
  occurred_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_routine_completion_events_occurrence
  ON routine_completion_events (occurrence_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_routine_completion_events_patient
  ON routine_completion_events (patient_id, occurred_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_routine_completion_events_client_op
  ON routine_completion_events (patient_id, event_type, client_op_id)
  WHERE client_op_id IS NOT NULL;

INSERT INTO routine_completion_events (
  occurrence_id,
  routine_id,
  patient_id,
  event_type,
  actor_id,
  actor_role,
  completion_source,
  reason,
  occurred_at
)
SELECT
  c.occurrence_id,
  o.routine_id,
  o.patient_id,
  'COMPLETED',
  c.completed_by,
  COALESCE(u.role::text, CASE
    WHEN c.completion_source = 'PATIENT_SELF' THEN 'PATIENT'
    WHEN c.completion_source = 'CAREGIVER_ASSISTED' THEN 'CAREGIVER'
    ELSE 'FAMILY'
  END),
  c.completion_source,
  c.notes,
  c.completed_at
FROM routine_completions c
JOIN routine_occurrences o ON o.id = c.occurrence_id
LEFT JOIN users u ON u.id = c.completed_by
WHERE NOT EXISTS (
  SELECT 1
  FROM routine_completion_events e
  WHERE e.occurrence_id = c.occurrence_id
    AND e.event_type = 'COMPLETED'
);
