/**
 * SureStep — modules/care-circles/permissions.service.ts
 *
 * Canonical Delegated Permissions Service.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.2, 4.1, 4.2)
 *   - docs/workflows/03-CARE-CIRCLE.md (Sections 9, 10)
 */

import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import { CANONICAL_PERMISSIONS, CanonicalPermissionName } from './care-circles.types';
import { syncUserSocketRooms } from '../../shared/realtime/socketRooms';

export class PermissionsService {
  private async assertPatientsInCircle(circleId: string, patientIds: string[], db: any = pool) {
    if (patientIds.length === 0) return;
    const assocRes = await db.query(
      `SELECT patient_id FROM patient_circle_associations
       WHERE circle_id = $1 AND patient_id = ANY($2::uuid[])`,
      [circleId, patientIds]
    );
    const valid = new Set(assocRes.rows.map((r: any) => r.patient_id));
    for (const pid of patientIds) {
      if (!valid.has(pid)) {
        throw new AppError(
          'PATIENT_NOT_IN_CIRCLE',
          'Permission patient scope must refer to a patient associated with this Care Circle',
          400
        );
      }
    }
  }

  private async assertCaregiverAssignmentsInCircle(
    circleId: string,
    caregiverUserId: string,
    patientIds: string[],
    db: any = pool
  ) {
    for (const pid of patientIds) {
      const assignRes = await db.query(
        `SELECT pa.id
         FROM patient_assignments pa
         JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
         JOIN care_circles c ON cr.circle_id = c.id
         WHERE cr.caregiver_id = $1
           AND pa.patient_id = $2
           AND cr.circle_id = $3
           AND pa.is_active = TRUE
           AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
           AND c.terminated_at IS NULL
         LIMIT 1`,
        [caregiverUserId, pid, circleId]
      );
      if (assignRes.rows.length === 0) {
        throw new AppError(
          'CAREGIVER_ASSIGNMENT_REQUIRED',
          'Caregiver must have an active patient assignment in this Care Circle for each selected patient',
          403
        );
      }
    }
  }

  private async getActorPermissionRows(
    circleId: string,
    actorId: string,
    db: any = pool
  ): Promise<Array<{ permission_name: string; patient_id: string | null }>> {
    const res = await db.query(
      `SELECT p.permission_name, p.patient_id FROM circle_permissions p
       JOIN care_circle_members m ON p.member_id = m.id
       WHERE m.circle_id = $1 AND m.user_id = $2`,
      [circleId, actorId]
    );
    return res.rows;
  }

  private assertActorRoutineScope(
    actorRows: Array<{ permission_name: string; patient_id: string | null }>,
    changedPatientIds: string[],
    touchesGlobalGrant: boolean,
    errorCode: string,
    message: string
  ) {
    const routineRows = actorRows.filter((r) => r.permission_name === 'Manage Routines');
    if (routineRows.some((r) => !r.patient_id)) {
      return;
    }
    if (touchesGlobalGrant) {
      throw new AppError(errorCode, message, 403);
    }
    const allowedPatients = new Set(routineRows.map((r) => r.patient_id).filter(Boolean));
    for (const pid of changedPatientIds) {
      if (!allowedPatients.has(pid)) {
        throw new AppError(errorCode, message, 403);
      }
    }
  }

  private async recordAuditLog(
    db: any,
    entry: {
      circleId: string;
      memberId: string;
      targetUserId: string;
      actorId: string;
      action: 'GRANT' | 'REVOKE' | 'SET_SYNC';
      permissionName?: string | null;
      patientId?: string | null;
      previousState?: any;
      newState?: any;
      reason?: string | null;
    }
  ) {
    await db.query(
      `INSERT INTO circle_permission_audit_logs (
         circle_id, member_id, target_user_id, actor_id, action,
         permission_name, patient_id, previous_state, new_state, reason
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10)`,
      [
        entry.circleId,
        entry.memberId,
        entry.targetUserId,
        entry.actorId,
        entry.action,
        entry.permissionName ?? null,
        entry.patientId ?? null,
        entry.previousState !== undefined ? JSON.stringify(entry.previousState) : null,
        entry.newState !== undefined ? JSON.stringify(entry.newState) : null,
        entry.reason ?? null,
      ]
    );
  }

  /**
   * Grant a canonical delegated permission to a Circle member (transactional).
   */
  async grantPermission(
    circleId: string,
    actorId: string,
    targetMemberId: string,
    permissionName: CanonicalPermissionName,
    patientId?: string | null
  ) {
    if (!CANONICAL_PERMISSIONS.includes(permissionName)) {
      throw new AppError(
        'INVALID_PERMISSION',
        `"${permissionName}" is not one of the canonical delegatable permissions`,
        400
      );
    }

    const scopedPatientId = permissionName === 'Manage Routines' && patientId ? patientId : null;
    if (patientId && permissionName !== 'Manage Routines') {
      throw new AppError(
        'INVALID_PERMISSION_SCOPE',
        'Patient scoping is only valid for "Manage Routines"',
        400
      );
    }

    const client = await pool.connect();
    let grantedRow: any;
    let notifyTargetUserId = '';

    try {
      await client.query('BEGIN');

      const circleRes = await client.query(
        'SELECT owner_id, terminated_at FROM care_circles WHERE id = $1 FOR UPDATE',
        [circleId]
      );
      const circle = circleRes.rows[0];
      if (!circle || circle.terminated_at) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
      }

      if (scopedPatientId) {
        await this.assertPatientsInCircle(circleId, [scopedPatientId], client);
      }

      const targetRes = await client.query(
        `SELECT m.id, m.user_id, m.role_in_circle, u.role as user_role
         FROM care_circle_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.id = $1 AND m.circle_id = $2
         FOR UPDATE`,
        [targetMemberId, circleId]
      );
      const targetMember = targetRes.rows[0];
      if (!targetMember) {
        throw new AppError('MEMBER_NOT_FOUND', 'Target member not found in this Care Circle', 404);
      }

      if (targetMember.role_in_circle === 'OWNER' || targetMember.user_id === circle.owner_id) {
        throw new AppError('OWNER_INTRINSIC_AUTHORITY', 'Circle Owner has intrinsic authority and does not receive permission rows', 400);
      }

      const targetUserRole = targetMember.user_role;
      if (targetUserRole === 'PATIENT') {
        throw new AppError(
          'PATIENT_PERMISSIONS_FORBIDDEN',
          'Patients cannot receive delegated Circle administration permissions',
          400
        );
      }

      const isCaregiverTarget =
        targetMember.role_in_circle === 'CAREGIVER' || targetUserRole === 'CAREGIVER';
      if (isCaregiverTarget) {
        if (permissionName !== 'Manage Routines') {
          throw new AppError(
            'CAREGIVER_PERMISSION_FORBIDDEN',
            'Caregivers can only receive "Manage Routines" as a delegated permission',
            403
          );
        }
        if (!scopedPatientId) {
          throw new AppError(
            'PATIENT_SCOPE_REQUIRED',
            'Patient scope ("patientId") is required when granting "Manage Routines" to a caregiver',
            400
          );
        }
        await this.assertCaregiverAssignmentsInCircle(circleId, targetMember.user_id, [scopedPatientId], client);
      } else if (permissionName === 'Manage Routines' && scopedPatientId) {
        throw new AppError(
          'FAMILY_ROUTINE_SCOPE_CIRCLE_ONLY',
          'Family "Manage Routines" permission must be Circle-scoped rather than patient-scoped',
          400
        );
      }

      const isOwner = actorId === circle.owner_id;
      if (!isOwner) {
        if (actorId === targetMember.user_id) {
          throw new AppError('SELF_GRANT_FORBIDDEN', 'A member cannot grant permissions to themselves', 403);
        }
        if (permissionName === 'Manage Member Permissions') {
          throw new AppError(
            'OWNER_ONLY_PERMISSION',
            'Only the Circle Owner can grant "Manage Member Permissions"',
            403
          );
        }

        const actorRows = await this.getActorPermissionRows(circleId, actorId, client);
        const actorPerms = actorRows.map((r) => r.permission_name);
        if (!actorPerms.includes('Manage Member Permissions')) {
          throw new AppError(
            'FORBIDDEN',
            'Only the Circle Owner or a member with "Manage Member Permissions" can grant permissions',
            403
          );
        }
        if (!actorPerms.includes(permissionName)) {
          throw new AppError(
            'CANNOT_GRANT_UNHELD_PERMISSION',
            `Cannot grant "${permissionName}" because you do not hold this permission yourself`,
            403
          );
        }
        if (permissionName === 'Manage Routines') {
          this.assertActorRoutineScope(
            actorRows,
            scopedPatientId ? [scopedPatientId] : [],
            !scopedPatientId,
            'CANNOT_GRANT_OUTSIDE_PATIENT_SCOPE',
            'Cannot grant "Manage Routines" outside your authorized patient scope'
          );
        }
      }

      const insertRes = scopedPatientId
        ? await client.query(
            `INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (member_id, permission_name, patient_id) WHERE patient_id IS NOT NULL
             DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = NOW()
             RETURNING *`,
            [targetMemberId, permissionName, scopedPatientId, actorId]
          )
        : await client.query(
            `INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by)
             VALUES ($1, $2, NULL, $3)
             ON CONFLICT (member_id, permission_name) WHERE patient_id IS NULL
             DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = NOW()
             RETURNING *`,
            [targetMemberId, permissionName, actorId]
          );

      grantedRow = insertRes.rows[0];
      notifyTargetUserId = targetMember.user_id;

      await this.recordAuditLog(client, {
        circleId,
        memberId: targetMemberId,
        targetUserId: notifyTargetUserId,
        actorId,
        action: 'GRANT',
        permissionName,
        patientId: scopedPatientId,
        newState: grantedRow,
      });

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await this.notifyPermissionsChanged(circleId, targetMemberId, notifyTargetUserId);
    return grantedRow;
  }

  /**
   * Revoke a canonical delegated permission (transactional).
   */
  async revokePermission(
    circleId: string,
    actorId: string,
    targetMemberId: string,
    permissionName: CanonicalPermissionName,
    patientId?: string | null
  ) {
    if (!CANONICAL_PERMISSIONS.includes(permissionName)) {
      throw new AppError(
        'INVALID_PERMISSION',
        `"${permissionName}" is not one of the canonical delegatable permissions`,
        400
      );
    }

    const client = await pool.connect();
    let revokedRows: any[] = [];
    let notifyTargetUserId = '';

    try {
      await client.query('BEGIN');

      const circleRes = await client.query(
        'SELECT owner_id, terminated_at FROM care_circles WHERE id = $1 FOR UPDATE',
        [circleId]
      );
      const circle = circleRes.rows[0];
      if (!circle || circle.terminated_at) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
      }

      const targetRes = await client.query(
        `SELECT m.id, m.user_id, m.role_in_circle, u.role as user_role
         FROM care_circle_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.id = $1 AND m.circle_id = $2
         FOR UPDATE`,
        [targetMemberId, circleId]
      );
      const targetMember = targetRes.rows[0];
      if (!targetMember) {
        throw new AppError('MEMBER_NOT_FOUND', 'Target member not found in this Care Circle', 404);
      }

      if (targetMember.role_in_circle === 'OWNER' || targetMember.user_id === circle.owner_id) {
        throw new AppError('OWNER_INTRINSIC_AUTHORITY', 'Circle Owner authority is intrinsic and cannot be revoked', 400);
      }
      if (targetMember.user_role === 'PATIENT') {
        throw new AppError(
          'PATIENT_PERMISSIONS_FORBIDDEN',
          'Patients cannot hold delegated Circle administration permissions',
          400
        );
      }

      const isOwner = actorId === circle.owner_id;
      if (!isOwner) {
        if (targetMember.user_id === actorId) {
          throw new AppError('SELF_GRANT_FORBIDDEN', 'A member cannot modify their own permissions', 403);
        }
        if (permissionName === 'Manage Member Permissions') {
          throw new AppError(
            'OWNER_ONLY_PERMISSION',
            'Only the Circle Owner can revoke "Manage Member Permissions"',
            403
          );
        }

        const actorRows = await this.getActorPermissionRows(circleId, actorId, client);
        const actorPerms = actorRows.map((row) => row.permission_name);
        if (!actorPerms.includes('Manage Member Permissions')) {
          throw new AppError(
            'FORBIDDEN',
            'Only the Circle Owner or a member with "Manage Member Permissions" can revoke permissions',
            403
          );
        }
        if (!actorPerms.includes(permissionName)) {
          throw new AppError(
            'CANNOT_REVOKE_UNHELD_PERMISSION',
            `Cannot revoke "${permissionName}" because you do not hold this permission yourself`,
            403
          );
        }
        if (permissionName === 'Manage Routines') {
          this.assertActorRoutineScope(
            actorRows,
            patientId ? [patientId] : [],
            !patientId,
            'CANNOT_REVOKE_OUTSIDE_PATIENT_SCOPE',
            'Cannot revoke "Manage Routines" outside your authorized patient scope'
          );
        }
      }

      const delRes = patientId
        ? await client.query(
            `DELETE FROM circle_permissions
             WHERE member_id = $1 AND permission_name = $2 AND patient_id = $3
             RETURNING *`,
            [targetMemberId, permissionName, patientId]
          )
        : await client.query(
            `DELETE FROM circle_permissions
             WHERE member_id = $1 AND permission_name = $2
             RETURNING *`,
            [targetMemberId, permissionName]
          );

      revokedRows = delRes.rows;
      notifyTargetUserId = targetMember.user_id;

      if (revokedRows.length > 0) {
        await this.recordAuditLog(client, {
          circleId,
          memberId: targetMemberId,
          targetUserId: notifyTargetUserId,
          actorId,
          action: 'REVOKE',
          permissionName,
          patientId: patientId ?? null,
          previousState: revokedRows,
        });
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    if (revokedRows.length > 0) {
      await this.notifyPermissionsChanged(circleId, targetMemberId, notifyTargetUserId);
    }

    return { success: true, revoked: revokedRows.length > 0 };
  }

  /**
   * Check if a user holds a specific canonical permission in a Care Circle.
   * Owner has intrinsic authority for all 4 canonical operations.
   */
  async hasPermission(
    circleId: string,
    userId: string,
    permissionName: CanonicalPermissionName,
    patientId?: string | null
  ): Promise<boolean> {
    const circleRes = await pool.query(
      'SELECT owner_id, terminated_at FROM care_circles WHERE id = $1',
      [circleId]
    );
    const circle = circleRes.rows[0];
    if (!circle || circle.terminated_at) {
      return false;
    }

    const userRes = await pool.query('SELECT role FROM users WHERE id = $1', [userId]);
    const userRole = userRes.rows[0]?.role;

    // Owner has intrinsic authority for administrative operations in their Circle.
    // Caregiver Owners never obtain unrestricted clinical/routine/memory authority by ownership alone.
    if (circle.owner_id === userId) {
      if (userRole !== 'CAREGIVER') {
        return true;
      }
      if (permissionName !== 'Manage Routines' && permissionName !== 'Manage Patient Memories') {
        return true;
      }
      if (permissionName === 'Manage Patient Memories') {
        if (!patientId) return false;
        const memConsentRes = await pool.query(
          `SELECT 1
           FROM patient_assignments pa
           JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
           JOIN patient_owner_care_agreements poca
             ON poca.circle_id = cr.circle_id
            AND poca.patient_id = pa.patient_id
            AND poca.caregiver_owner_id = $2
           WHERE cr.circle_id = $1
             AND cr.caregiver_id = $2
             AND pa.patient_id = $3
             AND pa.is_active = TRUE
             AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
             AND poca.status = 'ACCEPTED'
             AND poca.allow_memory_management = TRUE
           LIMIT 1`,
          [circleId, userId, patientId]
        );
        return memConsentRes.rows.length > 0;
      }
    }

    // Caregiver routine management requires active assignment plus either:
    // (a) explicit non-self 'Manage Routines' grant scoped to patientId, OR
    // (b) Caregiver Owner with Patient-agreed ASSISTED routine management (can_manage_own_routines = FALSE).
    if (userRole === 'CAREGIVER') {
      if (permissionName !== 'Manage Routines' || !patientId) {
        return false;
      }
      const cgPermRes = await pool.query(
        `SELECT 1
         FROM caregiver_relationships cr
         JOIN patient_assignments pa ON pa.relationship_id = cr.id AND pa.patient_id = $3
         JOIN care_circles c ON c.id = cr.circle_id
         LEFT JOIN patient_profiles pp ON pp.user_id = $3
         WHERE cr.circle_id = $1
           AND cr.caregiver_id = $2
           AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
           AND pa.is_active = TRUE
           AND c.terminated_at IS NULL
           AND (
             EXISTS (
               SELECT 1 FROM circle_permissions p
               JOIN care_circle_members m ON p.member_id = m.id
               WHERE m.circle_id = $1
                 AND m.user_id = $2
                 AND p.permission_name = 'Manage Routines'
                 AND p.patient_id = $3
                 AND p.granted_by <> $2
             )
             OR (
               c.owner_id = $2
               AND COALESCE(pp.care_mode, CASE WHEN pp.onboarding_source = 'FAMILY' THEN 'ASSISTED' ELSE 'SELF' END) = 'ASSISTED'
               AND COALESCE(pp.can_manage_own_routines, pp.onboarding_source <> 'FAMILY') = FALSE
             )
           )
         LIMIT 1`,
        [circleId, userId, patientId]
      );
      return cgPermRes.rows.length > 0;
    }

    // Check delegated permission row. Only FAMILY members hold administrative permissions.
    const permRes = await pool.query(
      `SELECT p.id FROM circle_permissions p
       JOIN care_circle_members m ON p.member_id = m.id
       JOIN users u ON u.id = m.user_id
       WHERE m.circle_id = $1 AND m.user_id = $2 AND p.permission_name = $3
         AND u.role = 'FAMILY'
         AND m.role_in_circle <> 'CAREGIVER'
         AND p.patient_id IS NULL`,
      [circleId, userId, permissionName]
    );

    return permRes.rows.length > 0;
  }

  /**
   * Set all delegated permissions for a specific member using diff semantics.
   * Actor must be Circle Owner or hold 'Manage Member Permissions'.
   *
   * Invariants (03-CARE-CIRCLE.md §9, §10):
   *   - Owner authority is intrinsic and cannot be targeted.
   *   - Patients cannot receive Circle administration permissions.
   *   - A delegate cannot self-grant or modify their own permission set.
   *   - `Manage Member Permissions` is Owner-controlled and is preserved for delegates.
   *   - A delegate can only add permissions they hold, and can only remove permissions
   *     they hold, so a full-set submission cannot silently widen or narrow authority.
   */
  async setMemberPermissions(
    circleId: string,
    actorId: string,
    targetMemberId: string,
    permissions: CanonicalPermissionName[],
    routinePatientIds?: string[] | null
  ) {
    if (!Array.isArray(permissions)) {
      throw new AppError('INVALID_PERMISSIONS', 'Permissions must be an array', 400);
    }
    for (const perm of permissions) {
      if (!CANONICAL_PERMISSIONS.includes(perm)) {
        throw new AppError(
          'INVALID_PERMISSION',
          `"${perm}" is not one of the canonical delegatable permissions`,
          400
        );
      }
    }

    const normalizedRoutinePatients = Array.isArray(routinePatientIds)
      ? [...new Set(routinePatientIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
      : null;

    let notifyTargetUserId = '';
    let changed = false;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const circleRes = await client.query(
        'SELECT owner_id, terminated_at FROM care_circles WHERE id = $1 FOR UPDATE',
        [circleId]
      );
      const circle = circleRes.rows[0];
      if (!circle || circle.terminated_at) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
      }

      if (normalizedRoutinePatients && normalizedRoutinePatients.length > 0) {
        await this.assertPatientsInCircle(circleId, normalizedRoutinePatients, client);
      }

      const targetRes = await client.query(
        `SELECT m.id, m.user_id, m.role_in_circle, u.role as user_role
         FROM care_circle_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.id = $1 AND m.circle_id = $2
         FOR UPDATE`,
        [targetMemberId, circleId]
      );
      const targetMember = targetRes.rows[0];
      if (!targetMember) {
        throw new AppError('MEMBER_NOT_FOUND', 'Target member not found in this Care Circle', 404);
      }

      if (targetMember.role_in_circle === 'OWNER' || targetMember.user_id === circle.owner_id) {
        throw new AppError('OWNER_INTRINSIC_AUTHORITY', 'Circle Owner has intrinsic authority and does not receive permission rows', 400);
      }
      if (targetMember.user_role === 'PATIENT') {
        throw new AppError(
          'PATIENT_PERMISSIONS_FORBIDDEN',
          'Patients cannot receive delegated Circle administration permissions',
          400
        );
      }
      notifyTargetUserId = targetMember.user_id;

      const isOwner = actorId === circle.owner_id;

      const existingRes = await client.query(
        'SELECT permission_name, patient_id FROM circle_permissions WHERE member_id = $1',
        [targetMemberId]
      );
      const existing = new Set(existingRes.rows.map((row: any) => row.permission_name));
      const existingRoutineGlobal = existingRes.rows.some(
        (row: any) => row.permission_name === 'Manage Routines' && !row.patient_id
      );
      const existingRoutinePatients = new Set<string>(
        existingRes.rows
          .filter((row: any) => row.permission_name === 'Manage Routines' && Boolean(row.patient_id))
          .map((row: any) => row.patient_id)
      );
      const requested = new Set(permissions);

      let actorRows: Array<{ permission_name: string; patient_id: string | null }> = [];
      if (!isOwner) {
        if (targetMember.user_id === actorId) {
          throw new AppError('SELF_GRANT_FORBIDDEN', 'A member cannot modify their own permissions', 403);
        }

        actorRows = await this.getActorPermissionRows(circleId, actorId, client);
        const actorPerms = new Set(actorRows.map((row) => row.permission_name));
        if (!actorPerms.has('Manage Member Permissions')) {
          throw new AppError(
            'FORBIDDEN',
            'Only the Circle Owner or a member with "Manage Member Permissions" can modify permissions',
            403
          );
        }

        // `Manage Member Permissions` is Owner-controlled. Delegates may submit the current
        // state but cannot grant or revoke it; any existing row is preserved.
        if (requested.has('Manage Member Permissions') && !existing.has('Manage Member Permissions')) {
          throw new AppError(
            'OWNER_ONLY_PERMISSION',
            'Only the Circle Owner can grant "Manage Member Permissions"',
            403
          );
        }
        requested.delete('Manage Member Permissions');
        if (existing.has('Manage Member Permissions')) {
          requested.add('Manage Member Permissions');
        }

        for (const perm of requested) {
          if (!existing.has(perm) && !actorPerms.has(perm)) {
            throw new AppError(
              'CANNOT_GRANT_UNHELD_PERMISSION',
              `Cannot grant "${perm}" because you do not hold this permission yourself`,
              403
            );
          }
        }
        for (const perm of existing) {
          if (perm === 'Manage Member Permissions') continue;
          if (!requested.has(perm) && !actorPerms.has(perm)) {
            throw new AppError(
              'CANNOT_REVOKE_UNHELD_PERMISSION',
              `Cannot revoke "${perm}" because you do not hold this permission yourself`,
              403
            );
          }
        }
      }

      const toAdd = [...requested].filter((perm) => !existing.has(perm));
      const toRemove = [...existing].filter((perm) => !requested.has(perm));
      const isCaregiverTarget =
        targetMember.role_in_circle === 'CAREGIVER' || targetMember.user_role === 'CAREGIVER';

      if (isCaregiverTarget) {
        for (const perm of requested) {
          if (perm !== 'Manage Routines') {
            throw new AppError(
              'CAREGIVER_PERMISSION_FORBIDDEN',
              'Caregivers can only receive "Manage Routines" as a delegated permission',
              403
            );
          }
        }
      } else if (requested.has('Manage Routines') && normalizedRoutinePatients !== null && normalizedRoutinePatients.length > 0) {
        throw new AppError(
          'FAMILY_ROUTINE_SCOPE_CIRCLE_ONLY',
          'Family "Manage Routines" permission must be Circle-scoped rather than patient-scoped',
          400
        );
      }

      const syncRoutineScope = isCaregiverTarget && requested.has('Manage Routines') && normalizedRoutinePatients !== null;

      if (!isOwner && (toAdd.includes('Manage Routines') || toRemove.includes('Manage Routines') || syncRoutineScope)) {
        const nextRoutineGlobal =
          requested.has('Manage Routines') && normalizedRoutinePatients === null
            ? existingRoutineGlobal || toAdd.includes('Manage Routines')
            : false;
        const nextRoutinePatients = !requested.has('Manage Routines')
          ? new Set<string>()
          : syncRoutineScope
            ? new Set<string>(normalizedRoutinePatients)
            : existingRoutinePatients;

        const changedPatients = new Set<string>();
        for (const pid of nextRoutinePatients) {
          if (!existingRoutinePatients.has(pid)) changedPatients.add(pid);
        }
        for (const pid of existingRoutinePatients) {
          if (!nextRoutinePatients.has(pid)) changedPatients.add(pid);
        }
        const touchesGlobalGrant = existingRoutineGlobal !== nextRoutineGlobal;

        this.assertActorRoutineScope(
          actorRows,
          [...changedPatients],
          touchesGlobalGrant,
          'CANNOT_MODIFY_OUTSIDE_PATIENT_SCOPE',
          'Cannot grant or revoke "Manage Routines" outside your authorized patient scope'
        );
      }

      if (isCaregiverTarget && requested.has('Manage Routines')) {
        if (normalizedRoutinePatients !== null && normalizedRoutinePatients.length === 0) {
          throw new AppError(
            'PATIENT_SCOPE_REQUIRED',
            'At least one patient must be selected when granting "Manage Routines" to a caregiver',
            400
          );
        }
        if (normalizedRoutinePatients === null && toAdd.includes('Manage Routines')) {
          throw new AppError(
            'PATIENT_SCOPE_REQUIRED',
            'Patient scope ("routinePatientIds") is required when granting "Manage Routines" to a caregiver',
            400
          );
        }
        if (normalizedRoutinePatients !== null) {
          await this.assertCaregiverAssignmentsInCircle(
            circleId,
            targetMember.user_id,
            normalizedRoutinePatients,
            client
          );
        }
      }

      if (toRemove.length > 0) {
        await client.query(
          `DELETE FROM circle_permissions
           WHERE member_id = $1 AND permission_name = ANY($2::text[])`,
          [targetMemberId, toRemove]
        );
      }

      if (syncRoutineScope) {
        await client.query(
          `DELETE FROM circle_permissions
           WHERE member_id = $1 AND permission_name = 'Manage Routines'`,
          [targetMemberId]
        );
        for (const pid of normalizedRoutinePatients) {
          await client.query(
            `INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by)
             VALUES ($1, 'Manage Routines', $2, $3)
             ON CONFLICT (member_id, permission_name, patient_id) WHERE patient_id IS NOT NULL
             DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = NOW()`,
            [targetMemberId, pid, actorId]
          );
        }
      }

      for (const perm of toAdd) {
        if (perm === 'Manage Routines' && syncRoutineScope) {
          continue;
        }
        await client.query(
          `INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by)
           VALUES ($1, $2, NULL, $3)
           ON CONFLICT (member_id, permission_name) WHERE patient_id IS NULL
           DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = NOW()`,
          [targetMemberId, perm, actorId]
        );
      }

      changed = toAdd.length > 0 || toRemove.length > 0 || syncRoutineScope;
      if (changed) {
        await this.recordAuditLog(client, {
          circleId,
          memberId: targetMemberId,
          targetUserId: notifyTargetUserId,
          actorId,
          action: 'SET_SYNC',
          previousState: existingRes.rows,
          newState: {
            permissions: [...requested],
            routinePatientIds: syncRoutineScope ? normalizedRoutinePatients : null,
          },
        });
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    if (changed) {
      await this.notifyPermissionsChanged(circleId, targetMemberId, notifyTargetUserId);
    }

    return await this.getMemberPermissions(targetMemberId);
  }

  /**
   * Broadcast a permission change so clients refresh authorization state immediately.
   */
  private async notifyPermissionsChanged(circleId: string, memberId: string, userId: string) {
    try {
      await syncUserSocketRooms(userId);
      const { createInAppNotification } = await import('../notifications/notification.service');
      await createInAppNotification({
        userId,
        notificationType: 'PERMISSION_UPDATED',
        priority: 'MEDIUM',
        titleKey: 'notifications.permissionsUpdatedTitle',
        bodyKey: 'notifications.permissionsUpdatedBody',
        templateParams: {},
        title: 'Care Circle Permissions Updated',
        body: 'Your Care Circle permission settings were updated. Open SureStep to review your access.',
        payload: {
          circleId,
          memberId,
          route_hint: 'care_circle',
        },
      }).catch(() => {});

      const { io } = await import('../../server');
      io.to(`circle:${circleId}`).emit('circle:permissions_changed', {
        circleId,
        memberId,
        userId,
      });
      io.to(`user:${userId}`).emit('circle:permissions_changed', {
        circleId,
        memberId,
        userId,
      });
    } catch (_) {
      // Socket delivery is best-effort; persistence is authoritative.
    }
  }

  /**
   * Get all permissions held by a specific member.
   */
  async getMemberPermissions(memberId: string) {
    const res = await pool.query(
      `SELECT id, member_id, permission_name, patient_id, granted_by, granted_at
       FROM circle_permissions
       WHERE member_id = $1
       ORDER BY granted_at ASC`,
      [memberId]
    );
    return res.rows;
  }
}

export const permissionsService = new PermissionsService();

