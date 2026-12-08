-- =============================================================================
-- SureStep — Migration 037: Late Routine Completion & Member Location Consent
-- =============================================================================
-- 1. Distinguishes late non-medication completions (`is_late_completion`) from
--    on-time completions in both `routine_completions` and
--    `routine_completion_events`.
-- 2. Stores explicit, revocable Care Circle member location-sharing consent in
--    PostgreSQL (`member_location_consents`), defaulting to disabled until a
--    Caregiver or Family member explicitly opts in.
-- =============================================================================

ALTER TABLE routine_completions
  ADD COLUMN IF NOT EXISTS is_late_completion BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE routine_completion_events
  ADD COLUMN IF NOT EXISTS is_late_completion BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS member_location_consents (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sharing_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  granted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_member_location_consents_enabled
  ON member_location_consents(user_id)
  WHERE sharing_enabled = TRUE;
