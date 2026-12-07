-- Migration 035: Care Circle Authorization Hardening & Permission Audit Trail
-- Additive, non-destructive migration:
--   1. Creates append-only `circle_permission_audit_logs` for immutable authorization history.
--   2. Creates `patient_capability_change_requests` for explicit agreed capability changes
--      for ASSISTED Patients (never silently overriding patient independence).
--   3. Audits existing Caregiver-owned Circles without orphaning them.
--   4. Audits & invalidates prohibited `circle_permissions` grants (preserving full previous
--      snapshots in `circle_permission_audit_logs` before removal from active `circle_permissions`):
--        - Any grant attached to a PATIENT account.
--        - Any non-'Manage Routines' grant attached to a CAREGIVER.
--        - Any unscoped (patient_id IS NULL) or self-granted or unassigned 'Manage Routines'
--          grant attached to a CAREGIVER.
--        - Any patient-scoped 'Manage Routines' grant attached to a FAMILY member (normalized
--          to Circle scope if not already held, with snapshot preserved).
--   5. Compatibility backfill for legacy FAMILY members affected by enforcing 'Manage Routines':
--        POLICY: A non-owner active FAMILY member (u.role = 'FAMILY', m.role_in_circle = 'MEMBER')
--        lacking Circle-scoped 'Manage Routines' receives a Circle-scoped backfill ONLY IF:
--          a) They have NOT had permissions previously revoked/synced away (checked against
--             circle_permission_audit_logs), AND
--          b) EITHER they have zero custom rows in `circle_permissions` (never customized by
--             the Owner) OR they have authored `routine_definitions` for a Patient in the Circle.
--        Members whose `circle_permissions` were already explicitly customized by an Owner
--        without 'Manage Routines' are audited (`MIGRATION_AUDIT`) and NOT silently granted.
--   6. Syncs `patient_profiles.care_mode = 'ASSISTED'` for Patients in active Circles.

-- ─── 1. Append-only Permission & Authorization Audit Trail ─────────────────────
CREATE TABLE IF NOT EXISTS circle_permission_audit_logs (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id       UUID          NULL REFERENCES care_circles(id) ON DELETE SET NULL,
  member_id       UUID          NULL,
  target_user_id  UUID          NULL REFERENCES users(id) ON DELETE SET NULL,
  actor_id        UUID          NULL REFERENCES users(id) ON DELETE SET NULL,
  action          VARCHAR(50)   NOT NULL CHECK (
    action IN (
      'GRANT',
      'REVOKE',
      'SET_SYNC',
      'MIGRATION_BACKFILL',
      'MIGRATION_INVALIDATED',
      'MIGRATION_AUDIT',
      'OWNERSHIP_TRANSFER',
      'CAPABILITY_CHANGE'
    )
  ),
  permission_name VARCHAR(64)   NULL,
  patient_id      UUID          NULL REFERENCES users(id) ON DELETE SET NULL,
  previous_state  JSONB         NULL,
  new_state       JSONB         NULL,
  reason          TEXT          NULL,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_circle_perm_audit_circle
  ON circle_permission_audit_logs (circle_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_circle_perm_audit_target
  ON circle_permission_audit_logs (target_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_circle_perm_audit_member_action
  ON circle_permission_audit_logs (member_id, action);

-- ─── 2. Explicit Agreed Workflow for ASSISTED Patient Capability Changes ──────
CREATE TABLE IF NOT EXISTS patient_capability_change_requests (
  id                          UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id                   UUID          NOT NULL REFERENCES care_circles(id) ON DELETE CASCADE,
  patient_id                  UUID          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requested_by                UUID          NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  initiator_role              VARCHAR(20)   NOT NULL CHECK (initiator_role IN ('PATIENT', 'FAMILY')),
  proposed_manage_own_routines BOOLEAN      NULL,
  proposed_find_caregivers    BOOLEAN       NULL,
  reason                      TEXT          NULL,
  status                      VARCHAR(20)   NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED')
  ),
  reviewed_by                 UUID          NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at                 TIMESTAMPTZ   NULL,
  created_at                  TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_uq_pending_patient_cap_change
  ON patient_capability_change_requests (circle_id, patient_id)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_patient_cap_change_patient
  ON patient_capability_change_requests (patient_id, status, created_at DESC);

-- ─── 3. Invitation Expiration Lookup Index ─────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_circle_invitations_expires_active
  ON circle_invitations (expires_at)
  WHERE status = 'ACTIVE';

-- ─── 4. Audit Legacy Caregiver-Owned Circles (Never Orphan) ────────────────────
INSERT INTO circle_permission_audit_logs (
  circle_id,
  target_user_id,
  actor_id,
  action,
  new_state,
  reason
)
SELECT
  c.id,
  c.owner_id,
  c.owner_id,
  'MIGRATION_AUDIT',
  jsonb_build_object(
    'circle_id', c.id,
    'circle_name', c.name,
    'owner_id', c.owner_id,
    'owner_role', u.role
  ),
  'LEGACY_CAREGIVER_OWNED_CIRCLE_PRESERVED'
FROM care_circles c
JOIN users u ON u.id = c.owner_id
WHERE c.terminated_at IS NULL
  AND u.role = 'CAREGIVER'
  AND NOT EXISTS (
    SELECT 1 FROM circle_permission_audit_logs al
    WHERE al.circle_id = c.id
      AND al.action = 'MIGRATION_AUDIT'
      AND al.reason = 'LEGACY_CAREGIVER_OWNED_CIRCLE_PRESERVED'
  );

-- ─── 5. Audit & Invalidate Prohibited Permission Grants ────────────────────────
-- 5a. Normalize any legacy patient-scoped Family 'Manage Routines' grant to Circle scope
INSERT INTO circle_permission_audit_logs (
  circle_id,
  member_id,
  target_user_id,
  actor_id,
  action,
  permission_name,
  patient_id,
  previous_state,
  new_state,
  reason
)
SELECT
  m.circle_id,
  cp.member_id,
  m.user_id,
  cp.granted_by,
  'MIGRATION_AUDIT',
  cp.permission_name,
  cp.patient_id,
  row_to_json(cp)::jsonb,
  jsonb_build_object('member_id', cp.member_id, 'permission_name', 'Manage Routines', 'patient_id', NULL),
  'NORMALIZE_FAMILY_MANAGE_ROUTINES_TO_CIRCLE_SCOPE'
FROM circle_permissions cp
JOIN care_circle_members m ON m.id = cp.member_id
JOIN users u ON u.id = m.user_id
WHERE u.role = 'FAMILY'
  AND m.role_in_circle <> 'CAREGIVER'
  AND cp.permission_name = 'Manage Routines'
  AND cp.patient_id IS NOT NULL;

INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by, granted_at)
SELECT DISTINCT ON (cp.member_id)
  cp.member_id,
  'Manage Routines',
  NULL,
  cp.granted_by,
  cp.granted_at
FROM circle_permissions cp
JOIN care_circle_members m ON m.id = cp.member_id
JOIN users u ON u.id = m.user_id
WHERE u.role = 'FAMILY'
  AND m.role_in_circle <> 'CAREGIVER'
  AND cp.permission_name = 'Manage Routines'
  AND cp.patient_id IS NOT NULL
ON CONFLICT (member_id, permission_name) WHERE patient_id IS NULL DO NOTHING;

DELETE FROM circle_permissions cp
USING care_circle_members m, users u
WHERE m.id = cp.member_id
  AND u.id = m.user_id
  AND u.role = 'FAMILY'
  AND m.role_in_circle <> 'CAREGIVER'
  AND cp.permission_name = 'Manage Routines'
  AND cp.patient_id IS NOT NULL;

-- 5b. Archive & remove prohibited grants (PATIENT permissions & non-routine / unscoped / self-granted / unassigned CAREGIVER grants)
WITH invalid_grants AS (
  SELECT
    cp.*,
    m.circle_id,
    m.user_id AS target_user_id,
    m.role_in_circle,
    u.role AS target_global_role,
    CASE
      WHEN u.role = 'PATIENT' THEN 'PATIENT_PERMISSIONS_PROHIBITED'
      WHEN cp.permission_name <> 'Manage Routines' THEN 'CAREGIVER_ADMIN_PERMISSION_PROHIBITED'
      WHEN cp.patient_id IS NULL THEN 'CAREGIVER_UNSCOPED_ROUTINE_PERMISSION_PROHIBITED'
      WHEN cp.granted_by = m.user_id THEN 'CAREGIVER_SELF_GRANT_PROHIBITED'
      ELSE 'CAREGIVER_LACKS_ACTIVE_ASSIGNMENT_FOR_PATIENT'
    END AS invalid_reason
  FROM circle_permissions cp
  JOIN care_circle_members m ON m.id = cp.member_id
  JOIN users u ON u.id = m.user_id
  WHERE
    u.role = 'PATIENT'
    OR (
      (m.role_in_circle = 'CAREGIVER' OR u.role = 'CAREGIVER')
      AND (
        cp.permission_name <> 'Manage Routines'
        OR cp.patient_id IS NULL
        OR cp.granted_by = m.user_id
        OR NOT EXISTS (
          SELECT 1
          FROM caregiver_relationships cr
          JOIN patient_assignments pa ON pa.relationship_id = cr.id
          JOIN care_circles c ON c.id = cr.circle_id
          WHERE cr.circle_id = m.circle_id
            AND cr.caregiver_id = m.user_id
            AND pa.patient_id = cp.patient_id
            AND pa.is_active = TRUE
            AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
            AND c.terminated_at IS NULL
        )
      )
    )
),
logged_invalid AS (
  INSERT INTO circle_permission_audit_logs (
    circle_id,
    member_id,
    target_user_id,
    actor_id,
    action,
    permission_name,
    patient_id,
    previous_state,
    new_state,
    reason
  )
  SELECT
    ig.circle_id,
    ig.member_id,
    ig.target_user_id,
    ig.granted_by,
    'MIGRATION_INVALIDATED',
    ig.permission_name,
    ig.patient_id,
    to_jsonb(ig),
    NULL,
    ig.invalid_reason
  FROM invalid_grants ig
  RETURNING member_id, permission_name, patient_id
)
DELETE FROM circle_permissions cp
USING invalid_grants ig
WHERE cp.id = ig.id;

-- ─── 6. Compatibility Backfill for Legacy Non-Owner FAMILY Members ─────────────
-- Record audit notice for customized Family members (have explicit permissions but NOT 'Manage Routines',
-- and never authored routines in this Circle) so they are NOT silently backfilled.
INSERT INTO circle_permission_audit_logs (
  circle_id,
  member_id,
  target_user_id,
  actor_id,
  action,
  permission_name,
  reason
)
SELECT
  m.circle_id,
  m.id,
  m.user_id,
  c.owner_id,
  'MIGRATION_AUDIT',
  'Manage Routines',
  'LEGACY_FAMILY_MEMBER_CUSTOM_PERMS_NO_ROUTINE_BACKFILL'
FROM care_circle_members m
JOIN care_circles c ON c.id = m.circle_id
JOIN users u ON u.id = m.user_id
WHERE c.terminated_at IS NULL
  AND u.role = 'FAMILY'
  AND m.role_in_circle = 'MEMBER'
  AND c.owner_id <> m.user_id
  AND NOT EXISTS (
    SELECT 1 FROM circle_permissions cp
    WHERE cp.member_id = m.id AND cp.permission_name = 'Manage Routines'
  )
  AND EXISTS (
    SELECT 1 FROM circle_permissions cp
    WHERE cp.member_id = m.id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM routine_definitions rd
    JOIN patient_circle_associations pca ON pca.patient_id = rd.patient_id
    WHERE pca.circle_id = m.circle_id AND rd.created_by = m.user_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM circle_permission_audit_logs al
    WHERE al.member_id = m.id
      AND al.action IN ('MIGRATION_BACKFILL', 'MIGRATION_AUDIT')
      AND al.reason = 'LEGACY_FAMILY_MEMBER_CUSTOM_PERMS_NO_ROUTINE_BACKFILL'
  );

-- Backfill 'Manage Routines' (Circle-scoped) for non-owner active FAMILY members who either:
--   1. Have zero custom permission rows in `circle_permissions` (never had delegated perms restricted), OR
--   2. Have authored at least one `routine_definitions` row for a Patient in this Circle,
-- AND have no prior permission revocation/backfill record in `circle_permission_audit_logs`.
WITH backfill_candidates AS (
  SELECT
    m.id AS member_id,
    m.circle_id,
    m.user_id AS target_user_id,
    c.owner_id AS granted_by,
    CASE
      WHEN EXISTS (
        SELECT 1
        FROM routine_definitions rd
        JOIN patient_circle_associations pca ON pca.patient_id = rd.patient_id
        WHERE pca.circle_id = m.circle_id AND rd.created_by = m.user_id
      ) THEN 'LEGACY_FAMILY_ROUTINE_AUTHOR_COMPATIBILITY_BACKFILL'
      ELSE 'LEGACY_FAMILY_UNRESTRICTED_MEMBER_COMPATIBILITY_BACKFILL'
    END AS backfill_reason
  FROM care_circle_members m
  JOIN care_circles c ON c.id = m.circle_id
  JOIN users u ON u.id = m.user_id
  WHERE c.terminated_at IS NULL
    AND u.role = 'FAMILY'
    AND m.role_in_circle = 'MEMBER'
    AND c.owner_id <> m.user_id
    AND NOT EXISTS (
      SELECT 1 FROM circle_permissions cp
      WHERE cp.member_id = m.id AND cp.permission_name = 'Manage Routines'
    )
    AND NOT EXISTS (
      SELECT 1 FROM circle_permission_audit_logs al
      WHERE al.member_id = m.id
        AND al.permission_name = 'Manage Routines'
        AND al.action IN ('REVOKE', 'SET_SYNC', 'MIGRATION_BACKFILL')
    )
    AND (
      NOT EXISTS (SELECT 1 FROM circle_permissions cp WHERE cp.member_id = m.id)
      OR EXISTS (
        SELECT 1
        FROM routine_definitions rd
        JOIN patient_circle_associations pca ON pca.patient_id = rd.patient_id
        WHERE pca.circle_id = m.circle_id AND rd.created_by = m.user_id
      )
    )
),
inserted_perms AS (
  INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by)
  SELECT
    bc.member_id,
    'Manage Routines',
    NULL,
    bc.granted_by
  FROM backfill_candidates bc
  ON CONFLICT (member_id, permission_name) WHERE patient_id IS NULL DO NOTHING
  RETURNING id, member_id, permission_name, patient_id, granted_by, granted_at
)
INSERT INTO circle_permission_audit_logs (
  circle_id,
  member_id,
  target_user_id,
  actor_id,
  action,
  permission_name,
  patient_id,
  previous_state,
  new_state,
  reason
)
SELECT
  bc.circle_id,
  bc.member_id,
  bc.target_user_id,
  bc.granted_by,
  'MIGRATION_BACKFILL',
  'Manage Routines',
  NULL,
  NULL,
  to_jsonb(ip),
  bc.backfill_reason
FROM inserted_perms ip
JOIN backfill_candidates bc ON bc.member_id = ip.member_id;

-- ─── 7. Ensure Active Circle Patients Have care_mode = 'ASSISTED' ─────────────
UPDATE patient_profiles pp
SET care_mode = 'ASSISTED', updated_at = NOW()
WHERE pp.care_mode <> 'ASSISTED'
  AND EXISTS (
    SELECT 1
    FROM patient_circle_associations pca
    JOIN care_circles c ON c.id = pca.circle_id
    WHERE pca.patient_id = pp.user_id
      AND c.terminated_at IS NULL
  );
