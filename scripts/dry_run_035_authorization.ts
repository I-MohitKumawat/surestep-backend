/**
 * Dry-Run Impact Report for Migration 035 (`035_authorization_hardening.sql`)
 *
 * Strictly READ-ONLY: executes SELECT queries only (zero mutations) to report:
 *   1. Existing Caregiver-owned active Care Circles preserved without orphaning.
 *   2. Prohibited Caregiver/Patient permission grants that would be archived & invalidated.
 *   3. Family patient-scoped 'Manage Routines' rows that would be normalized to Circle scope.
 *   4. Legacy non-owner Family members eligible for 'Manage Routines' compatibility backfill
 *      vs customized Family members intentionally left without backfill.
 *   5. Active Circle Patients whose `care_mode` would be synced to 'ASSISTED'.
 *
 * Run:
 *   DATABASE_URL=postgresql://... npx ts-node --project tsconfig.json scripts/dry_run_035_authorization.ts
 */
import 'dotenv/config';
import pool from '../db/config';

export async function generate035DryRunReport() {
  const [
    caregiverCirclesRes,
    prohibitedGrantsRes,
    familyScopedRoutineRes,
    backfillEligibleRes,
    customizedSkippedRes,
    patientCareModeRes,
  ] = await Promise.all([
    pool.query(`
      SELECT c.id AS circle_id, c.name AS circle_name, c.owner_id, u.name AS owner_name, u.role AS owner_role
      FROM care_circles c
      JOIN users u ON u.id = c.owner_id
      WHERE c.terminated_at IS NULL AND u.role = 'CAREGIVER'
      ORDER BY c.created_at ASC
    `),
    pool.query(`
      SELECT
        cp.id, cp.member_id, m.circle_id, m.user_id, u.name AS user_name, u.role AS global_role,
        m.role_in_circle, cp.permission_name, cp.patient_id, cp.granted_by,
        CASE
          WHEN u.role = 'PATIENT' THEN 'PATIENT_PERMISSIONS_PROHIBITED'
          WHEN cp.permission_name <> 'Manage Routines' THEN 'CAREGIVER_ADMIN_PERMISSION_PROHIBITED'
          WHEN cp.patient_id IS NULL THEN 'CAREGIVER_UNSCOPED_ROUTINE_PERMISSION_PROHIBITED'
          WHEN cp.granted_by = m.user_id THEN 'CAREGIVER_SELF_GRANT_PROHIBITED'
          ELSE 'CAREGIVER_LACKS_ACTIVE_ASSIGNMENT_FOR_PATIENT'
        END AS reason
      FROM circle_permissions cp
      JOIN care_circle_members m ON m.id = cp.member_id
      JOIN users u ON u.id = m.user_id
      WHERE u.role = 'PATIENT'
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
      ORDER BY cp.granted_at ASC
    `),
    pool.query(`
      SELECT cp.id, cp.member_id, m.circle_id, m.user_id, u.name AS user_name, cp.patient_id
      FROM circle_permissions cp
      JOIN care_circle_members m ON m.id = cp.member_id
      JOIN users u ON u.id = m.user_id
      WHERE u.role = 'FAMILY'
        AND m.role_in_circle <> 'CAREGIVER'
        AND cp.permission_name = 'Manage Routines'
        AND cp.patient_id IS NOT NULL
    `),
    pool.query(`
      SELECT
        m.id AS member_id, m.circle_id, c.name AS circle_name, m.user_id, u.name AS user_name,
        EXISTS (
          SELECT 1
          FROM routine_definitions rd
          JOIN patient_circle_associations pca ON pca.patient_id = rd.patient_id
          WHERE pca.circle_id = m.circle_id AND rd.created_by = m.user_id
        ) AS has_authored_routines,
        NOT EXISTS (SELECT 1 FROM circle_permissions cp WHERE cp.member_id = m.id) AS has_zero_custom_perms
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
        AND (
          NOT EXISTS (SELECT 1 FROM circle_permissions cp WHERE cp.member_id = m.id)
          OR EXISTS (
            SELECT 1
            FROM routine_definitions rd
            JOIN patient_circle_associations pca ON pca.patient_id = rd.patient_id
            WHERE pca.circle_id = m.circle_id AND rd.created_by = m.user_id
          )
        )
      ORDER BY m.joined_at ASC
    `),
    pool.query(`
      SELECT m.id AS member_id, m.circle_id, c.name AS circle_name, m.user_id, u.name AS user_name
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
        AND EXISTS (SELECT 1 FROM circle_permissions cp WHERE cp.member_id = m.id)
        AND NOT EXISTS (
          SELECT 1
          FROM routine_definitions rd
          JOIN patient_circle_associations pca ON pca.patient_id = rd.patient_id
          WHERE pca.circle_id = m.circle_id AND rd.created_by = m.user_id
        )
      ORDER BY m.joined_at ASC
    `),
    pool.query(`
      SELECT pp.user_id, u.name, pp.care_mode, pp.onboarding_source
      FROM patient_profiles pp
      JOIN users u ON u.id = pp.user_id
      WHERE pp.care_mode <> 'ASSISTED'
        AND EXISTS (
          SELECT 1 FROM patient_circle_associations pca
          JOIN care_circles c ON c.id = pca.circle_id
          WHERE pca.patient_id = pp.user_id AND c.terminated_at IS NULL
        )
    `),
  ]);

  return {
    legacyCaregiverOwnedCirclesPreserved: caregiverCirclesRes.rows,
    prohibitedGrantsToInvalidate: prohibitedGrantsRes.rows,
    familyScopedRoutinesToNormalize: familyScopedRoutineRes.rows,
    legacyFamilyMembersEligibleForBackfill: backfillEligibleRes.rows,
    customizedFamilyMembersLeftUnchanged: customizedSkippedRes.rows,
    activeCirclePatientsToSyncAssisted: patientCareModeRes.rows,
  };
}

if (require.main === module) {
  (async () => {
    try {
      const report = await generate035DryRunReport();
      console.log('======================================================================');
      console.log('MIGRATION 035 DRY-RUN AUTHORIZATION IMPACT REPORT (READ-ONLY)');
      console.log('======================================================================');
      console.log(`1. Legacy Caregiver-owned active Circles preserved: ${report.legacyCaregiverOwnedCirclesPreserved.length}`);
      console.log(`2. Prohibited Caregiver/Patient grants to invalidate: ${report.prohibitedGrantsToInvalidate.length}`);
      console.log(`3. Family patient-scoped 'Manage Routines' to normalize: ${report.familyScopedRoutinesToNormalize.length}`);
      console.log(`4. Legacy Family members eligible for 'Manage Routines' backfill: ${report.legacyFamilyMembersEligibleForBackfill.length}`);
      console.log(`5. Customized Family members NOT backfilled (respecting explicit config): ${report.customizedFamilyMembersLeftUnchanged.length}`);
      console.log(`6. Active Circle Patients to sync care_mode='ASSISTED': ${report.activeCirclePatientsToSyncAssisted.length}`);
      console.log(JSON.stringify(report, null, 2));
    } finally {
      await pool.end();
    }
  })().catch((err) => {
    console.error('[DryRun035] Failed:', err);
    process.exit(1);
  });
}
