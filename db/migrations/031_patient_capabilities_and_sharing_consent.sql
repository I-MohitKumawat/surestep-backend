-- Migration 031: Separate patient onboarding_source provenance from ongoing care_mode,
-- persistent independent capabilities (can_manage_own_routines, can_find_caregivers),
-- separate patient location sharing consent (location_sharing_enabled),
-- consented invitation join preferences, and capability audit logs.
-- Rollback compatibility: all added columns are additive; onboarding_source is preserved unchanged.

ALTER TABLE patient_profiles
  ADD COLUMN IF NOT EXISTS care_mode VARCHAR(20) NOT NULL DEFAULT 'SELF',
  ADD COLUMN IF NOT EXISTS can_manage_own_routines BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS can_find_caregivers BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS location_sharing_enabled BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_patient_care_mode'
  ) THEN
    ALTER TABLE patient_profiles
      ADD CONSTRAINT chk_patient_care_mode CHECK (care_mode IN ('SELF', 'ASSISTED'));
  END IF;
END $$;

UPDATE patient_profiles pp
SET
  care_mode = CASE
    WHEN pp.onboarding_source = 'FAMILY' THEN 'ASSISTED'
    WHEN EXISTS (
      SELECT 1 FROM patient_circle_associations pca
      JOIN care_circles c ON pca.circle_id = c.id
      WHERE pca.patient_id = pp.user_id AND c.terminated_at IS NULL
    ) THEN 'ASSISTED'
    ELSE 'SELF'
  END,
  can_manage_own_routines = (pp.onboarding_source <> 'FAMILY'),
  can_find_caregivers = (pp.onboarding_source <> 'FAMILY');

ALTER TABLE circle_join_requests
  ADD COLUMN IF NOT EXISTS requested_manage_own_routines BOOLEAN NULL,
  ADD COLUMN IF NOT EXISTS requested_find_caregivers BOOLEAN NULL;

CREATE TABLE IF NOT EXISTS patient_capability_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  changed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  source VARCHAR(50) NOT NULL,
  circle_id UUID NULL REFERENCES care_circles(id) ON DELETE SET NULL,
  care_mode VARCHAR(20) NOT NULL,
  can_manage_own_routines BOOLEAN NOT NULL,
  can_find_caregivers BOOLEAN NOT NULL,
  location_sharing_enabled BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_patient_cap_audit_patient
  ON patient_capability_audit_logs (patient_id, created_at DESC);
