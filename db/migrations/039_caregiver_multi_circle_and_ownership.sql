-- Migration 039: Multi-Circle Caregiver Ownership, Concurrent Ownership Limits & Patient Agreement
-- Additive, non-destructive forward migration:
--   1. Replaces the V1 global single-owner unique index on `care_circles` with role-aware
--      row-locked triggers so CAREGIVER users may own and participate in multiple active
--      Care Circles while FAMILY users remain limited to 1 active Circle and PATIENT users
--      remain limited to 1 active primary Circle and 0 owned Circles.
--   2. Preserves all existing records, memberships, relationships, permissions, and assignments
--      without auto-granting new patient access or restoring previously revoked permissions.
--   3. Allows 'CAREGIVER' Circle Owners to participate as `initiator_role` in
--      `patient_capability_change_requests` while still requiring explicit Patient agreement.
--   4. Adds explicit Patient agreement tracking (`patient_owner_care_agreements` and
--      `circle_join_requests.requested_owner_care_assignment`) so Caregiver Circle Owners
--      cannot self-assign or obtain Patient clinical/memory access without Patient consent.

-- ─── 1. Replace V1 single-owner index with non-unique index + concurrent triggers ──
DROP INDEX IF EXISTS idx_uq_active_care_circle_owner;

CREATE INDEX IF NOT EXISTS idx_care_circles_active_owner
  ON care_circles (owner_id)
  WHERE terminated_at IS NULL;

CREATE OR REPLACE FUNCTION enforce_care_circle_owner_policy()
RETURNS TRIGGER AS $$
DECLARE
  v_owner RECORD;
  v_conflict BOOLEAN;
BEGIN
  IF NEW.terminated_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- Serialize concurrent creation/ownership-transfer targeting the same owner
  SELECT id, role, is_active, deleted_at
    INTO v_owner
    FROM users
   WHERE id = NEW.owner_id
   FOR UPDATE;

  IF NOT FOUND OR COALESCE(v_owner.is_active, FALSE) = FALSE OR v_owner.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Circle owner account is missing or inactive'
      USING ERRCODE = '23503';
  END IF;

  IF v_owner.role = 'PATIENT' THEN
    RAISE EXCEPTION 'Patients cannot create or own Care Circles'
      USING ERRCODE = '23514';
  END IF;

  IF v_owner.role = 'FAMILY' THEN
    SELECT EXISTS (
      SELECT 1
        FROM care_circles c
       WHERE c.owner_id = NEW.owner_id
         AND c.terminated_at IS NULL
         AND c.id <> NEW.id
      UNION ALL
      SELECT 1
        FROM care_circle_members m
        JOIN care_circles c ON c.id = m.circle_id
       WHERE m.user_id = NEW.owner_id
         AND c.terminated_at IS NULL
         AND c.id <> NEW.id
    ) INTO v_conflict;

    IF v_conflict THEN
      RAISE EXCEPTION 'Family accounts are limited to one active Care Circle'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_enforce_care_circle_owner_policy ON care_circles;
CREATE TRIGGER trg_enforce_care_circle_owner_policy
  BEFORE INSERT OR UPDATE OF owner_id, terminated_at ON care_circles
  FOR EACH ROW
  EXECUTE FUNCTION enforce_care_circle_owner_policy();

-- Enforce single active Circle membership for PATIENT and FAMILY users under concurrency
CREATE OR REPLACE FUNCTION enforce_single_circle_membership_policy()
RETURNS TRIGGER AS $$
DECLARE
  v_user RECORD;
  v_circle RECORD;
  v_conflict BOOLEAN;
BEGIN
  SELECT id, role
    INTO v_user
    FROM users
   WHERE id = NEW.user_id
   FOR UPDATE;

  IF NOT FOUND OR v_user.role = 'CAREGIVER' THEN
    RETURN NEW;
  END IF;

  SELECT id, terminated_at
    INTO v_circle
    FROM care_circles
   WHERE id = NEW.circle_id;

  IF NOT FOUND OR v_circle.terminated_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM care_circles c
     WHERE c.owner_id = NEW.user_id
       AND c.terminated_at IS NULL
       AND c.id <> NEW.circle_id
    UNION ALL
    SELECT 1
      FROM care_circle_members m
      JOIN care_circles c ON c.id = m.circle_id
     WHERE m.user_id = NEW.user_id
       AND c.terminated_at IS NULL
       AND m.circle_id <> NEW.circle_id
    UNION ALL
    SELECT 1
      FROM patient_circle_associations pca
      JOIN care_circles c ON c.id = pca.circle_id
     WHERE pca.patient_id = NEW.user_id
       AND c.terminated_at IS NULL
       AND pca.circle_id <> NEW.circle_id
  ) INTO v_conflict;

  IF v_conflict THEN
    RAISE EXCEPTION 'User role % is limited to one active Care Circle', v_user.role
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_enforce_single_circle_membership_policy ON care_circle_members;
CREATE TRIGGER trg_enforce_single_circle_membership_policy
  BEFORE INSERT OR UPDATE OF circle_id, user_id ON care_circle_members
  FOR EACH ROW
  EXECUTE FUNCTION enforce_single_circle_membership_policy();

CREATE OR REPLACE FUNCTION enforce_patient_single_primary_circle()
RETURNS TRIGGER AS $$
DECLARE
  v_conflict BOOLEAN;
  v_circle_active BOOLEAN;
BEGIN
  PERFORM 1 FROM users WHERE id = NEW.patient_id FOR UPDATE;

  SELECT (terminated_at IS NULL)
    INTO v_circle_active
    FROM care_circles
   WHERE id = NEW.circle_id;

  IF COALESCE(v_circle_active, FALSE) = FALSE THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM patient_circle_associations pca
      JOIN care_circles c ON c.id = pca.circle_id
     WHERE pca.patient_id = NEW.patient_id
       AND c.terminated_at IS NULL
       AND pca.circle_id <> NEW.circle_id
    UNION ALL
    SELECT 1
      FROM care_circle_members m
      JOIN care_circles c ON c.id = m.circle_id
     WHERE m.user_id = NEW.patient_id
       AND c.terminated_at IS NULL
       AND m.circle_id <> NEW.circle_id
  ) INTO v_conflict;

  IF v_conflict THEN
    RAISE EXCEPTION 'Patient can belong to only one active primary Care Circle'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_enforce_patient_single_primary_circle ON patient_circle_associations;
CREATE TRIGGER trg_enforce_patient_single_primary_circle
  BEFORE INSERT OR UPDATE OF circle_id, patient_id ON patient_circle_associations
  FOR EACH ROW
  EXECUTE FUNCTION enforce_patient_single_primary_circle();

-- ─── 2. Capability request support for Caregiver Circle Owners (Patient-agreed) ─
ALTER TABLE patient_capability_change_requests
  DROP CONSTRAINT IF EXISTS patient_capability_change_requests_initiator_role_check;

ALTER TABLE patient_capability_change_requests
  ADD CONSTRAINT patient_capability_change_requests_initiator_role_check
  CHECK (initiator_role IN ('PATIENT', 'FAMILY', 'CAREGIVER'));

-- ─── 3. Explicit Patient Agreement for Caregiver Owner Care & Memories ─────────
ALTER TABLE circle_join_requests
  ADD COLUMN IF NOT EXISTS requested_owner_care_assignment BOOLEAN NULL;

CREATE TABLE IF NOT EXISTS patient_owner_care_agreements (
  id                       UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id                UUID        NOT NULL REFERENCES care_circles(id) ON DELETE CASCADE,
  patient_id               UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  caregiver_owner_id       UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requested_by             UUID        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  initiator_role           VARCHAR(20) NOT NULL CHECK (initiator_role IN ('CAREGIVER', 'PATIENT')),
  status                   VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'REVOKED')
  ),
  allow_memory_management  BOOLEAN     NOT NULL DEFAULT FALSE,
  reason                   TEXT        NULL,
  responded_by             UUID        NULL REFERENCES users(id) ON DELETE SET NULL,
  responded_at             TIMESTAMPTZ NULL,
  revoked_at               TIMESTAMPTZ NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_uq_pending_owner_care_agreement
  ON patient_owner_care_agreements (circle_id, patient_id, caregiver_owner_id)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_owner_care_agreement_lookup
  ON patient_owner_care_agreements (circle_id, patient_id, caregiver_owner_id, status, created_at DESC);
