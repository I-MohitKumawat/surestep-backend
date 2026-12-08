/**
 * SureStep — modules/care-circles/care-circles.service.ts
 *
 * Core Care Circle lifecycle and membership coordination service.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.2, 4.1, 4.2)
 *   - docs/workflows/03-CARE-CIRCLE.md (Sections 1, 4, 5)
 */

import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import { deriveSafetyObservation } from '../../shared/utils/safetyObservation';
import { isValidUuid } from '../../shared/middleware/validateUuid';
import {
  emitRelationshipAccessChange,
  syncCircleSocketRooms,
  syncUserSocketRooms,
} from '../../shared/realtime/socketRooms';

export class CareCirclesService {
  /**
   * Create a new Care Circle.
   * Rules:
   *   - PATIENT accounts cannot create or own a Care Circle.
   *   - FAMILY accounts can own/belong to at most 1 active Care Circle.
   *   - CAREGIVER accounts can create and own multiple active Care Circles and belong to multiple Circles.
   */
  async createCareCircle(ownerId: string, name: string) {
    const trimmedName = (name || '').trim();
    if (trimmedName.length < 2) {
      throw new AppError('INVALID_INPUT', 'Care Circle name must be at least 2 characters', 400);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Serialize concurrent circle creation and ownership transfer for this user
      const userRes = await client.query(
        'SELECT id, role, is_active, deleted_at FROM users WHERE id = $1 FOR UPDATE',
        [ownerId]
      );
      const user = userRes.rows[0];
      if (!user || !user.is_active || user.deleted_at) {
        throw new AppError('USER_NOT_FOUND', 'Active user not found', 404);
      }

      if (user.role === 'PATIENT') {
        throw new AppError('PATIENT_CANNOT_CREATE_CIRCLE', 'Patients cannot create or own a Care Circle', 403);
      }
      if (user.role !== 'FAMILY' && user.role !== 'CAREGIVER') {
        throw new AppError('FORBIDDEN', 'Only Family and Caregiver users can create a Care Circle', 403);
      }

      if (user.role === 'FAMILY') {
        const existingOwned = await client.query(
          'SELECT id FROM care_circles WHERE owner_id = $1 AND terminated_at IS NULL',
          [ownerId]
        );
        if (existingOwned.rows.length > 0) {
          throw new AppError(
            'ACTIVE_CIRCLE_EXISTS',
            'Family accounts can own at most one active Care Circle.',
            409
          );
        }

        const existingMember = await client.query(
          `SELECT m.id FROM care_circle_members m
           JOIN care_circles c ON m.circle_id = c.id
           WHERE m.user_id = $1 AND c.terminated_at IS NULL`,
          [ownerId]
        );
        if (existingMember.rows.length > 0) {
          throw new AppError(
            'ACTIVE_CIRCLE_EXISTS',
            'Family accounts can participate in at most one active Care Circle.',
            409
          );
        }
      }

      const circleRes = await client.query(
        `INSERT INTO care_circles (name, owner_id)
         VALUES ($1, $2)
         RETURNING *`,
        [trimmedName, ownerId]
      );
      const circle = circleRes.rows[0];

      const memberRes = await client.query(
        `INSERT INTO care_circle_members (circle_id, user_id, role_in_circle)
         VALUES ($1, $2, 'OWNER')
         RETURNING *`,
        [circle.id, ownerId]
      );

      await client.query('COMMIT');

      await syncUserSocketRooms(ownerId);

      return {
        ...circle,
        membership: memberRes.rows[0],
      };
    } catch (err: any) {
      await client.query('ROLLBACK');
      if (err?.code === '23505') {
        throw new AppError(
          'ACTIVE_CIRCLE_EXISTS',
          'Account is limited to one active Care Circle.',
          409
        );
      }
      if (err?.code === '23514') {
        throw new AppError('PATIENT_CANNOT_CREATE_CIRCLE', 'Patients cannot create or own a Care Circle', 403);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Get Care Circle details, verifying caller has access.
   * Membership is separated from patient assignments: joined Caregivers may inspect limited
   * Circle metadata and their own membership/relationship state without clinical patient access.
   */
  async getCareCircle(circleId: string, requestingUserId: string) {
    if (!isValidUuid(circleId) || !isValidUuid(requestingUserId)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid UUID format', 422);
    }

    const circleRes = await pool.query(
      `SELECT c.*, u.name as owner_name, u.email as owner_email, u.phone as owner_phone, u.role as owner_role
       FROM care_circles c
       JOIN users u ON c.owner_id = u.id
       WHERE c.id = $1`,
      [circleId]
    );
    const circle = circleRes.rows[0];
    if (!circle) {
      throw new AppError('CIRCLE_NOT_FOUND', 'Care Circle not found', 404);
    }

    const userRes = await pool.query('SELECT role FROM users WHERE id = $1', [requestingUserId]);
    const userGlobalRole = userRes.rows[0]?.role;

    const memberCheck = await pool.query(
      `SELECT COALESCE(
         (SELECT 'PATIENT' FROM patient_circle_associations
          WHERE circle_id = $1 AND patient_id = $2),
         (SELECT 'OWNER' FROM care_circles
          WHERE id = $1 AND owner_id = $2),
         (SELECT role_in_circle FROM care_circle_members
          WHERE circle_id = $1 AND user_id = $2)
       ) AS role_in_circle`,
      [circleId, requestingUserId]
    );

    const callerRole = memberCheck.rows[0]?.role_in_circle;
    if (!callerRole) {
      throw new AppError('ACCESS_DENIED', 'You do not belong to this Care Circle', 403);
    }

    let relationshipStatus: string | null = null;
    let relationshipId: string | null = null;
    let noticeExpiresAt: string | null = null;
    let assignedPatientIds: string[] = [];

    if (userGlobalRole === 'CAREGIVER') {
      const [relRes, assignRes] = await Promise.all([
        pool.query(
          `SELECT id, status, notice_expires_at
           FROM caregiver_relationships
           WHERE circle_id = $1 AND caregiver_id = $2
           ORDER BY created_at DESC
           LIMIT 1`,
          [circleId, requestingUserId]
        ),
        pool.query(
          `SELECT pa.patient_id
           FROM patient_assignments pa
           JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
           WHERE cr.circle_id = $1
             AND cr.caregiver_id = $2
             AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
             AND pa.is_active = TRUE`,
          [circleId, requestingUserId]
        ),
      ]);
      relationshipId = relRes.rows[0]?.id ?? null;
      relationshipStatus = relRes.rows[0]?.status ?? null;
      noticeExpiresAt = relRes.rows[0]?.notice_expires_at ?? null;
      assignedPatientIds = assignRes.rows.map((r: any) => r.patient_id);
    }

    const effectiveActorRole =
      callerRole === 'PATIENT' ? 'PATIENT' : (userGlobalRole || callerRole);
    const isOwner = circle.owner_id === requestingUserId;

    const [members, patients] = await Promise.all([
      this.getCircleMembers(circleId, {
        id: requestingUserId,
        role: effectiveActorRole,
        isOwner,
        assignedPatientIds,
      }),
      this.getCirclePatients(circleId, {
        id: requestingUserId,
        role: effectiveActorRole,
        isOwner,
      }),
    ]);

    return {
      ...circle,
      owner_email: isOwner || userGlobalRole === 'FAMILY' ? circle.owner_email : null,
      owner_phone: isOwner || userGlobalRole === 'FAMILY' ? circle.owner_phone : null,
      callerRole,
      isOwner,
      relationshipId,
      relationshipStatus,
      noticeExpiresAt,
      assignedPatientIds,
      members,
      patients,
    };
  }

  /**
   * Canonical listUserCircles: returns all active Care Circles where the user is Owner,
   * Member, or associated Patient. Supports multi-Circle Caregivers without assignment-hiding.
   */
  async listUserCircles(userId: string) {
    if (!isValidUuid(userId)) {
      return [];
    }

    const userRes = await pool.query('SELECT role FROM users WHERE id = $1', [userId]);
    const userGlobalRole = userRes.rows[0]?.role;

    const circlesRes = await pool.query(
      `SELECT DISTINCT ON (c.id)
              c.*,
              u_own.name AS owner_name,
              u_own.role AS owner_role,
              CASE
                WHEN pca.id IS NOT NULL THEN 'PATIENT'
                WHEN c.owner_id = $1 THEN 'OWNER'
                ELSE COALESCE(m.role_in_circle, 'CAREGIVER')
              END AS caller_role,
              (c.owner_id = $1) AS is_owner,
              m.id AS member_id,
              pca.id AS association_id
       FROM care_circles c
       JOIN users u_own ON u_own.id = c.owner_id
       LEFT JOIN care_circle_members m ON m.circle_id = c.id AND m.user_id = $1
       LEFT JOIN patient_circle_associations pca ON pca.circle_id = c.id AND pca.patient_id = $1
       LEFT JOIN caregiver_relationships cr
         ON cr.circle_id = c.id AND cr.caregiver_id = $1 AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
       WHERE c.terminated_at IS NULL
         AND (
           c.owner_id = $1
           OR m.id IS NOT NULL
           OR pca.id IS NOT NULL
           OR cr.id IS NOT NULL
         )
       ORDER BY c.id, (c.owner_id = $1) DESC, c.created_at ASC`,
      [userId]
    );

    const hydrated = await Promise.all(
      circlesRes.rows.map(async (circle: any) => {
        const callerRole = circle.caller_role;
        const isOwner = Boolean(circle.is_owner);
        const effectiveActorRole =
          callerRole === 'PATIENT' ? 'PATIENT' : (userGlobalRole || callerRole);

        let relationshipId: string | null = null;
        let relationshipStatus: string | null = null;
        let noticeExpiresAt: string | null = null;
        let assignedPatientIds: string[] = [];

        if (userGlobalRole === 'CAREGIVER') {
          const [relRes, assignRes] = await Promise.all([
            pool.query(
              `SELECT id, status, notice_expires_at
               FROM caregiver_relationships
               WHERE circle_id = $1 AND caregiver_id = $2
               ORDER BY created_at DESC
               LIMIT 1`,
              [circle.id, userId]
            ),
            pool.query(
              `SELECT pa.patient_id
               FROM patient_assignments pa
               JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
               WHERE cr.circle_id = $1
                 AND cr.caregiver_id = $2
                 AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
                 AND pa.is_active = TRUE`,
              [circle.id, userId]
            ),
          ]);
          relationshipId = relRes.rows[0]?.id ?? null;
          relationshipStatus = relRes.rows[0]?.status ?? null;
          noticeExpiresAt = relRes.rows[0]?.notice_expires_at ?? null;
          assignedPatientIds = assignRes.rows.map((r: any) => r.patient_id);
        }

        const [members, patients] = await Promise.all([
          this.getCircleMembers(circle.id, {
            id: userId,
            role: effectiveActorRole,
            isOwner,
            assignedPatientIds,
          }),
          this.getCirclePatients(circle.id, {
            id: userId,
            role: effectiveActorRole,
            isOwner,
          }),
        ]);

        return {
          ...circle,
          callerRole,
          isOwner,
          relationshipId,
          relationshipStatus,
          noticeExpiresAt,
          assignedPatientIds,
          members,
          patients,
        };
      })
    );

    hydrated.sort((a, b) => {
      if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
      const aAssigned = (a.assignedPatientIds?.length || 0) > 0;
      const bAssigned = (b.assignedPatientIds?.length || 0) > 0;
      if (aAssigned !== bAssigned) return aAssigned ? -1 : 1;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });

    return hydrated;
  }

  /**
   * Backward-compatible helper returning the primary active Circle (or null).
   */
  async getUserActiveCircle(userId: string) {
    const circles = await this.listUserCircles(userId);
    return circles[0] ?? null;
  }

  /**
   * Update Care Circle name (Circle Owner only).
   */
  async updateCareCircleName(circleId: string, actorId: string, name: string) {
    const trimmedName = (name || '').trim();
    if (trimmedName.length < 2) {
      throw new AppError('INVALID_INPUT', 'Care Circle name must be at least 2 characters', 400);
    }

    const circleRes = await pool.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
    const circle = circleRes.rows[0];
    if (!circle) {
      throw new AppError('CIRCLE_NOT_FOUND', 'Care Circle not found', 404);
    }
    if (circle.terminated_at) {
      throw new AppError('CIRCLE_TERMINATED', 'Cannot modify a terminated Care Circle', 400);
    }
    if (circle.owner_id !== actorId) {
      throw new AppError('OWNER_ONLY', 'Only the Circle Owner can modify the Care Circle name', 403);
    }

    const updateRes = await pool.query(
      `UPDATE care_circles SET name = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [trimmedName, circleId]
    );
    return updateRes.rows[0];
  }

  /**
   * Terminate a Care Circle (Circle Owner only).
   * Rules:
   *   - Sets terminated_at = NOW().
   *   - Automatically ends active caregiver relationships.
   *   - Deactivates active patient assignments.
   *   - Revokes active invitations and pending join requests.
   */
  async terminateCareCircle(circleId: string, actorId: string) {
    const circleRes = await pool.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
    const circle = circleRes.rows[0];
    if (!circle) {
      throw new AppError('CIRCLE_NOT_FOUND', 'Care Circle not found', 404);
    }
    if (circle.terminated_at) {
      throw new AppError('CIRCLE_ALREADY_TERMINATED', 'Care Circle is already terminated', 400);
    }
    if (circle.owner_id !== actorId) {
      throw new AppError('OWNER_ONLY', 'Only the Circle Owner can terminate the Care Circle', 403);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Mark circle terminated
      const res = await client.query(
        `UPDATE care_circles SET terminated_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`,
        [circleId]
      );

      // 2. Terminate active caregiver relationships
      await client.query(
        `UPDATE caregiver_relationships
         SET status = 'TERMINATED', ended_at = NOW(), termination_reason = 'CIRCLE_TERMINATED'
         WHERE circle_id = $1 AND status != 'TERMINATED'`,
        [circleId]
      );

      // 3. Deactivate patient assignments belonging to relationships of this circle
      await client.query(
        `UPDATE patient_assignments
         SET is_active = FALSE
         WHERE relationship_id IN (SELECT id FROM caregiver_relationships WHERE circle_id = $1)`,
        [circleId]
      );

      // 4. Revoke active invitations
      await client.query(
        `UPDATE circle_invitations SET status = 'REVOKED' WHERE circle_id = $1 AND status = 'ACTIVE'`,
        [circleId]
      );

      // 5. Cancel pending join requests
      await client.query(
        `UPDATE circle_join_requests SET status = 'REJECTED', reviewed_at = NOW() WHERE circle_id = $1 AND status = 'PENDING'`,
        [circleId]
      );

      // 6. Deactivate Circle-owned Safe Zones
      await client.query(
        `UPDATE safe_zones SET is_active = FALSE, updated_at = NOW() WHERE circle_id = $1 AND is_active = TRUE`,
        [circleId]
      );

      const affectedUsersRes = await client.query(
        `SELECT owner_id AS user_id FROM care_circles WHERE id = $1
         UNION
         SELECT user_id FROM care_circle_members WHERE circle_id = $1
         UNION
         SELECT caregiver_id AS user_id FROM caregiver_relationships WHERE circle_id = $1
         UNION
         SELECT patient_id AS user_id FROM patient_circle_associations WHERE circle_id = $1`,
        [circleId]
      );
      const affectedUserIds = affectedUsersRes.rows.map((r: any) => r.user_id).filter(Boolean);

      const circlePatientsRes = await client.query(
        `SELECT patient_id FROM patient_circle_associations WHERE circle_id = $1`,
        [circleId],
      );
      for (const row of circlePatientsRes.rows) {
        if (row.patient_id) {
          await this.restoreCapabilitiesOnCircleExit(
            client,
            circleId,
            row.patient_id,
            actorId,
            'CIRCLE_TERMINATED',
          );
        }
      }

      await client.query('COMMIT');

      // Every participant loses Circle-derived rooms and Patient access immediately.
      await syncCircleSocketRooms(circleId);
      try {
        const { io } = await import('../../server');
        for (const uid of affectedUserIds) {
          io.to(`user:${uid}`).emit('circle:terminated', { circleId });
          io.to(`user:${uid}`).emit('relationship:change', {
            type: 'CIRCLE_TERMINATED',
            circleId,
          });
        }
      } catch (_) {}

      return res.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Remove a Patient from all Circle Safe Zone monitoring configuration.
   * Zones with no remaining monitored Patients are deactivated but retained
   * (08-LOCATION-AND-SAFE-ZONES.md §7).
   */
  private async detachPatientFromSafeZones(client: any, circleId: string, patientId: string) {
    await client.query(
      `DELETE FROM safe_zone_monitors
       WHERE patient_id = $1
         AND safe_zone_id IN (SELECT id FROM safe_zones WHERE circle_id = $2)`,
      [patientId, circleId]
    );

    await client.query(
      `UPDATE safe_zones z
       SET is_active = FALSE, updated_at = NOW()
       WHERE z.circle_id = $1
         AND z.is_active = TRUE
         AND NOT EXISTS (
           SELECT 1 FROM safe_zone_monitors szm WHERE szm.safe_zone_id = z.id
         )`,
      [circleId]
    );
  }

  /**
   * Restore safe post-circle capabilities for a departing/removed Patient:
   *  - SELF-onboarded patients return to independent care_mode = 'SELF' with both capabilities restored.
   *  - FAMILY-onboarded assisted patients do NOT auto-escalate self-CRUD or discovery without approval.
   */
  private async restoreCapabilitiesOnCircleExit(
    client: any,
    circleId: string,
    patientId: string,
    actorId: string,
    auditSource: 'CIRCLE_LEFT' | 'CIRCLE_REMOVED' | 'CIRCLE_TERMINATED',
  ) {
    const profRes = await client.query(
      `SELECT onboarding_source, care_mode, can_manage_own_routines, can_find_caregivers, location_sharing_enabled
       FROM patient_profiles
       WHERE user_id = $1
       FOR UPDATE`,
      [patientId],
    );
    const prof = profRes.rows[0];
    if (!prof) return;

    const isSelfProvenance = prof.onboarding_source !== 'FAMILY';
    const nextCareMode = isSelfProvenance ? 'SELF' : 'ASSISTED';
    const nextManageRoutines = isSelfProvenance ? true : Boolean(prof.can_manage_own_routines);
    const nextFindCaregivers = isSelfProvenance ? true : Boolean(prof.can_find_caregivers);
    const nextLocationSharing = prof.location_sharing_enabled ?? true;

    await client.query(
      `UPDATE patient_profiles
       SET care_mode = $2,
           can_manage_own_routines = $3,
           can_find_caregivers = $4,
           updated_at = NOW()
       WHERE user_id = $1`,
      [patientId, nextCareMode, nextManageRoutines, nextFindCaregivers],
    );

    await client.query(
      `INSERT INTO patient_capability_audit_logs (
         patient_id, changed_by, source, circle_id,
         care_mode, can_manage_own_routines, can_find_caregivers, location_sharing_enabled
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        patientId,
        actorId,
        auditSource,
        circleId,
        nextCareMode,
        nextManageRoutines,
        nextFindCaregivers,
        nextLocationSharing,
      ],
    );
  }

  /**
   * List members of a Care Circle with their user profile info and granted canonical permissions.
   * For CAREGIVER callers:
   *   - Non-owner Caregivers do not receive private Patient member contact fields or unassigned Patient rows.
   *   - Caregiver Owners receive Circle administrative permissions, excluding unassigned Patient contacts.
   */
  async getCircleMembers(
    circleId: string,
    actor?: { id: string; role: string; isOwner?: boolean; assignedPatientIds?: string[] },
  ) {
    const res = await pool.query(
      `SELECT m.id, m.id as member_id, m.circle_id, m.user_id, m.role_in_circle, m.joined_at,
              u.name, u.email, u.phone, u.role as user_global_role,
              COALESCE(NULLIF(u.photo_url, ''), NULLIF(fp.avatar_url, '')) AS photo_url,
              CASE
                WHEN (m.role_in_circle = 'OWNER' OR c.owner_id = m.user_id) AND u.role <> 'CAREGIVER' THEN
                  json_build_array(
                    json_build_object('permission_name', 'Manage Member Permissions'),
                    json_build_object('permission_name', 'Manage Caregiver Relationships'),
                    json_build_object('permission_name', 'Search/Request Caregivers'),
                    json_build_object('permission_name', 'Manage Patient Memories'),
                    json_build_object('permission_name', 'Manage Routines')
                  )
                WHEN (m.role_in_circle = 'OWNER' OR c.owner_id = m.user_id) AND u.role = 'CAREGIVER' THEN
                  json_build_array(
                    json_build_object('permission_name', 'Manage Member Permissions'),
                    json_build_object('permission_name', 'Manage Caregiver Relationships'),
                    json_build_object('permission_name', 'Search/Request Caregivers')
                  )
                ELSE
                  COALESCE(
                    json_agg(
                      json_build_object(
                        'id', p.id,
                        'permission_name', p.permission_name,
                        'patient_id', p.patient_id,
                        'granted_by', p.granted_by,
                        'granted_at', p.granted_at
                      )
                    ) FILTER (WHERE p.id IS NOT NULL),
                    '[]'::json
                  )
              END as permissions
       FROM care_circle_members m
       JOIN care_circles c ON m.circle_id = c.id
       JOIN users u ON m.user_id = u.id
       LEFT JOIN family_profiles fp ON fp.user_id = u.id
       LEFT JOIN circle_permissions p ON m.id = p.member_id
       WHERE m.circle_id = $1
       GROUP BY m.id, c.owner_id, u.id, fp.user_id
       ORDER BY m.joined_at ASC`,
      [circleId]
    );
    const assignedSet = new Set(actor?.assignedPatientIds || []);
    const isCaregiverViewer = actor?.role === 'CAREGIVER';

    return res.rows
      .filter((row: any) => {
        if (!isCaregiverViewer || actor?.isOwner) return true;
        if (row.user_global_role === 'PATIENT') {
          return assignedSet.has(row.user_id);
        }
        return true;
      })
      .map((row: any) => {
        const records = Array.isArray(row.permissions) ? row.permissions : [];
        const distinctPerms = Array.from(
          new Set(records.map((p: any) => p.permission_name).filter(Boolean))
        );
        const routinePatientIds = records
          .filter((p: any) => p.permission_name === 'Manage Routines' && p.patient_id)
          .map((p: any) => p.patient_id);

        const isUnassignedPatientForCaregiver =
          isCaregiverViewer && row.user_global_role === 'PATIENT' && !assignedSet.has(row.user_id);

        return {
          ...row,
          email: isUnassignedPatientForCaregiver ? null : row.email,
          phone: isUnassignedPatientForCaregiver ? null : row.phone,
          photo_url: isUnassignedPatientForCaregiver ? null : row.photo_url,
          id: row.member_id || row.id,
          is_owner: row.role_in_circle === 'OWNER',
          permissions: distinctPerms,
          routine_patient_ids: routinePatientIds,
          permission_records: records,
        };
      });
  }

  /**
   * List Patients associated with a Care Circle, scoped by caller role.
   * For CAREGIVER callers:
   *   - Non-owner Caregivers only see Patients actively assigned to them.
   *   - Caregiver Owners see associated Patients in their owned Circle so they can manage
   *     relationships/agreements, but all private clinical, contact, and location fields are
   *     strictly redacted unless the Caregiver Owner holds an active assignment for that Patient.
   */
  async getCirclePatients(circleId: string, actor?: { id: string; role: string; isOwner?: boolean }) {
    const params: any[] = [circleId];
    const extraFilters: string[] = [];

    let callerIsCaregiverOwner = Boolean(actor?.role === 'CAREGIVER' && actor?.isOwner);
    if (actor?.role === 'CAREGIVER' && actor?.isOwner === undefined) {
      const ownerRes = await pool.query('SELECT owner_id FROM care_circles WHERE id = $1', [circleId]);
      callerIsCaregiverOwner = ownerRes.rows[0]?.owner_id === actor.id;
    }

    if (actor?.role === 'PATIENT') {
      params.push(actor.id);
      extraFilters.push(`pca.patient_id = $${params.length}`);
    } else if (actor?.role === 'CAREGIVER' && !callerIsCaregiverOwner) {
      params.push(actor.id);
      extraFilters.push(
        `EXISTS (
           SELECT 1
           FROM patient_assignments pa
           JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
           JOIN care_circles c_rel ON cr.circle_id = c_rel.id
           WHERE cr.circle_id = pca.circle_id
             AND cr.caregiver_id = $${params.length}
             AND pa.patient_id = pca.patient_id
             AND pa.is_active = TRUE
             AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
             AND c_rel.terminated_at IS NULL
         )`
      );
    }

    let caregiverAssignExpr = 'FALSE AS is_assigned';
    if (actor?.role === 'CAREGIVER') {
      params.push(actor.id);
      caregiverAssignExpr = `EXISTS (
        SELECT 1
        FROM patient_assignments pa_self
        JOIN caregiver_relationships cr_self ON pa_self.relationship_id = cr_self.id
        JOIN care_circles c_self ON cr_self.circle_id = c_self.id
        WHERE cr_self.circle_id = pca.circle_id
          AND cr_self.caregiver_id = $${params.length}
          AND pa_self.patient_id = pca.patient_id
          AND pa_self.is_active = TRUE
          AND cr_self.status IN ('ACTIVE', 'NOTICE_PERIOD')
          AND c_self.terminated_at IS NULL
      ) AS is_assigned`;
    }

    const whereClause = [`pca.circle_id = $1`, ...extraFilters].join(' AND ');
    const res = await pool.query(
      `SELECT u.id, u.id as patient_id, pca.id as association_id, pca.circle_id, pca.associated_at,
              u.name, u.email, u.phone, u.photo_url, u.date_of_birth, u.gender,
              ${caregiverAssignExpr},
              COALESCE(
                pp.care_mode,
                CASE WHEN pp.onboarding_source = 'FAMILY' THEN 'ASSISTED' ELSE 'SELF' END
              ) AS care_mode,
              COALESCE(pp.can_manage_own_routines, pp.onboarding_source <> 'FAMILY', TRUE) AS can_manage_own_routines,
              COALESCE(pp.can_find_caregivers, pp.onboarding_source <> 'FAMILY', TRUE) AS can_find_caregivers,
              COALESCE(pp.location_sharing_enabled, TRUE) AS location_sharing_enabled,
              ps.safety_state, ps.location_state, ps.sos_active,
              ps.last_known_lat, ps.last_known_lng, ps.last_ping_at,
              lp.accuracy_m,
              (
                SELECT COUNT(*)::int
                FROM safe_zone_monitors szm
                JOIN safe_zones sz2 ON sz2.id = szm.safe_zone_id
                JOIN care_circles c2 ON sz2.circle_id = c2.id
                WHERE szm.patient_id = u.id
                  AND sz2.is_active = TRUE
                  AND c2.terminated_at IS NULL
              ) AS monitored_zone_count,
              (
                SELECT COUNT(*)::int
                FROM safety_alerts ssa
                WHERE ssa.patient_id = u.id AND ssa.status <> 'RESOLVED'
              ) AS open_alerts_count
       FROM patient_circle_associations pca
       JOIN users u ON pca.patient_id = u.id
       LEFT JOIN patient_profiles pp ON pp.user_id = u.id
       LEFT JOIN patient_states ps ON ps.patient_id = u.id
       LEFT JOIN LATERAL (
         SELECT accuracy_m FROM location_pings
         WHERE patient_id = u.id
         ORDER BY recorded_at DESC LIMIT 1
       ) lp ON TRUE
       WHERE ${whereClause}
       ORDER BY pca.associated_at ASC`,
      params
    );
    return res.rows.map((row: any) => {
      if (actor?.role === 'CAREGIVER' && !row.is_assigned) {
        return {
          id: row.id,
          patient_id: row.patient_id,
          association_id: row.association_id,
          circle_id: row.circle_id,
          associated_at: row.associated_at,
          name: row.name,
          email: null,
          phone: null,
          photo_url: null,
          date_of_birth: null,
          gender: null,
          is_assigned: false,
          clinical_access_allowed: false,
          care_mode: row.care_mode,
          can_manage_own_routines: Boolean(row.can_manage_own_routines),
          can_find_caregivers: Boolean(row.can_find_caregivers),
          location_sharing_enabled: false,
          safety_state: null,
          safety_verified: false,
          safety_observation_status: 'UNAVAILABLE',
          location_state: null,
          location_freshness: 'UNAVAILABLE',
          location_access_allowed: false,
          sos_active: false,
          last_known_lat: null,
          last_known_lng: null,
          last_ping_at: null,
          monitored_zone_count: 0,
          open_alerts_count: 0,
        };
      }

      const sharingEnabled = row.location_sharing_enabled !== false;
      const derived = deriveSafetyObservation({
        locationSharingEnabled: sharingEnabled,
        lastPingAt: row.last_ping_at,
        accuracyM: row.accuracy_m,
        monitoredZoneCount: Number(row.monitored_zone_count ?? 0),
        rawSafetyState: row.safety_state,
        locationState: row.location_state,
        sosActive: row.sos_active,
        openAlertsCount: row.open_alerts_count,
      });
      return {
        ...row,
        clinical_access_allowed: true,
        last_known_lat: sharingEnabled ? row.last_known_lat : null,
        last_known_lng: sharingEnabled ? row.last_known_lng : null,
        last_ping_at: sharingEnabled ? row.last_ping_at : null,
        safety_state: derived.safety_state,
        safety_verified: derived.safety_verified,
        safety_observation_status: derived.safety_observation_status,
        location_freshness: derived.location_freshness,
        location_access_allowed: sharingEnabled,
      };
    });
  }

  /**
   * Remove a member from a Care Circle.
   * Actor must be Circle Owner OR member holding 'Manage Member Permissions'.
   * Cannot remove the Circle Owner.
   * Atomically terminates caregiver relationships and deactivates assignments if target is a caregiver.
   */
  async removeCircleMember(circleId: string, actorId: string, memberIdToRemove: string) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Fetch circle
      const circleRes = await client.query(
        'SELECT owner_id, terminated_at FROM care_circles WHERE id = $1 FOR UPDATE',
        [circleId]
      );
      const circle = circleRes.rows[0];
      if (!circle || circle.terminated_at) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
      }

      // 2. Fetch target member
      const targetRes = await client.query(
        'SELECT id, user_id, role_in_circle FROM care_circle_members WHERE id = $1 AND circle_id = $2 FOR UPDATE',
        [memberIdToRemove, circleId]
      );
      const targetMember = targetRes.rows[0];
      if (!targetMember) {
        throw new AppError('MEMBER_NOT_FOUND', 'Circle member not found', 404);
      }

      // Target cannot be the Owner
      if (targetMember.role_in_circle === 'OWNER' || targetMember.user_id === circle.owner_id) {
        throw new AppError('CANNOT_REMOVE_OWNER', 'The Circle Owner cannot be removed from the Care Circle', 403);
      }

      // 3. Authorization check
      if (circle.owner_id !== actorId) {
        const permRes = await client.query(
          `SELECT p.id FROM circle_permissions p
           JOIN care_circle_members m ON p.member_id = m.id
           WHERE m.circle_id = $1 AND m.user_id = $2 AND p.permission_name = 'Manage Member Permissions'`,
          [circleId, actorId]
        );
        if (permRes.rows.length === 0) {
          throw new AppError(
            'FORBIDDEN',
            'Only the Circle Owner or a member with "Manage Member Permissions" can remove members',
            403
          );
        }
      }

      const targetUserRes = await client.query('SELECT role FROM users WHERE id = $1', [targetMember.user_id]);
      const targetRole = targetUserRes.rows[0]?.role;

      if (targetRole === 'CAREGIVER' || targetMember.role_in_circle === 'CAREGIVER') {
        await client.query(
          `UPDATE caregiver_relationships
           SET status = 'TERMINATED', ended_at = NOW(), termination_reason = 'MEMBER_REMOVED'
           WHERE circle_id = $1 AND caregiver_id = $2 AND status != 'TERMINATED'`,
          [circleId, targetMember.user_id]
        );
        await client.query(
          `UPDATE patient_assignments
           SET is_active = FALSE
           WHERE relationship_id IN (
             SELECT id FROM caregiver_relationships WHERE circle_id = $1 AND caregiver_id = $2
           )`,
          [circleId, targetMember.user_id]
        );
      }

      if (targetRole === 'PATIENT') {
        await client.query(
          `UPDATE patient_assignments
           SET is_active = FALSE
           WHERE patient_id = $1
             AND relationship_id IN (SELECT id FROM caregiver_relationships WHERE circle_id = $2)`,
          [targetMember.user_id, circleId]
        );
        await this.detachPatientFromSafeZones(client, circleId, targetMember.user_id);
        await client.query(
          `DELETE FROM patient_circle_associations WHERE circle_id = $1 AND patient_id = $2`,
          [circleId, targetMember.user_id]
        );
        await this.restoreCapabilitiesOnCircleExit(
          client,
          circleId,
          targetMember.user_id,
          actorId,
          'CIRCLE_REMOVED',
        );
      }

      await client.query('DELETE FROM circle_permissions WHERE member_id = $1', [memberIdToRemove]);
      await client.query('DELETE FROM care_circle_members WHERE id = $1', [memberIdToRemove]);

      await client.query('COMMIT');

      const wasCaregiver = targetRole === 'CAREGIVER' || targetMember.role_in_circle === 'CAREGIVER';
      if (targetRole === 'PATIENT') {
        await Promise.all([
          syncUserSocketRooms(targetMember.user_id),
          syncCircleSocketRooms(circleId),
        ]);
      } else {
        await syncUserSocketRooms(targetMember.user_id);
      }

      if (wasCaregiver) {
        await emitRelationshipAccessChange(
          [targetMember.user_id],
          {
            type: 'RELATIONSHIP_TERMINATED',
            circleId,
            caregiverId: targetMember.user_id,
            reason: 'MEMBER_REMOVED',
          },
          circleId
        );
      }

      try {
        const { createInAppNotification } = await import('../notifications/notification.service');
        await createInAppNotification({
          userId: targetMember.user_id,
          notificationType: 'CARE_CIRCLE_MEMBER_REMOVED',
          priority: 'MEDIUM',
          titleKey: 'notifications.memberRemovedTitle',
          bodyKey: 'notifications.memberRemovedBody',
          templateParams: {},
          title: 'Care Circle Update',
          body: 'Your Care Circle membership status changed.',
          payload: { circleId, route_hint: 'care_circle' },
        });
      } catch (_) {}

      try {
        const { io } = await import('../../server');
        io.to(`user:${targetMember.user_id}`).emit('circle:member_removed', {
          circleId,
          memberId: memberIdToRemove,
          userId: targetMember.user_id,
          removedBy: actorId,
          removedAt: new Date().toISOString(),
        });
        io.to(`circle:${circleId}`).emit('circle:member_removed', {
          circleId,
          memberId: memberIdToRemove,
          userId: targetMember.user_id,
          removedBy: actorId,
          removedAt: new Date().toISOString(),
        });
      } catch (_) {}

      return { success: true, removedMemberId: memberIdToRemove };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Transfer Care Circle ownership (03-CARE-CIRCLE.md §12).
   * Rules:
   *   - Only current Circle Owner can transfer.
   *   - Recipient must be an active member of this Care Circle.
   *   - Recipient must not be a Patient.
   *   - New Owner receives intrinsic Owner authority (no permission row).
   *   - Previous Owner becomes a regular MEMBER.
   *   - Circle remains with exactly one Owner.
   */
  async transferOwnership(circleId: string, currentOwnerId: string, newOwnerId: string) {
    if (!newOwnerId || typeof newOwnerId !== 'string') {
      throw new AppError('VALIDATION_ERROR', 'newOwnerId is required', 400);
    }
    if (!isValidUuid(newOwnerId) || !isValidUuid(circleId)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid UUID format', 422);
    }
    if (currentOwnerId === newOwnerId) {
      throw new AppError('INVALID_RECIPIENT', 'New owner must be different from current owner', 400);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Fetch and lock circle
      const circleRes = await client.query(
        'SELECT id, owner_id, terminated_at FROM care_circles WHERE id = $1 FOR UPDATE',
        [circleId]
      );
      const circle = circleRes.rows[0];
      if (!circle) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Care Circle not found', 404);
      }
      if (circle.terminated_at) {
        throw new AppError('CIRCLE_TERMINATED', 'Cannot transfer ownership of a terminated Care Circle', 400);
      }
      if (circle.owner_id !== currentOwnerId) {
        throw new AppError('OWNER_ONLY', 'Only the current Circle Owner can transfer ownership', 403);
      }

      // 2. Fetch and lock recipient user (eligible active Family or Caregiver member)
      const userRes = await client.query('SELECT id, role, is_active FROM users WHERE id = $1 FOR UPDATE', [newOwnerId]);
      const recipientUser = userRes.rows[0];
      if (!recipientUser || recipientUser.is_active === false) {
        throw new AppError('USER_NOT_FOUND', 'Recipient user not found', 404);
      }
      if (recipientUser.role === 'PATIENT') {
        throw new AppError('INVALID_RECIPIENT', 'Care Circle ownership cannot be transferred to a Patient', 400);
      }
      if (recipientUser.role !== 'FAMILY' && recipientUser.role !== 'CAREGIVER') {
        throw new AppError(
          'INVALID_RECIPIENT',
          'Care Circle ownership can only be transferred to an eligible active Family or Caregiver member',
          400
        );
      }

      // 3. Respect recipient ownership limits under concurrency (Family max 1 active Circle)
      if (recipientUser.role === 'FAMILY') {
        const conflictRes = await client.query(
          `SELECT id FROM care_circles WHERE owner_id = $1 AND terminated_at IS NULL AND id <> $2
           UNION ALL
           SELECT m.id FROM care_circle_members m
           JOIN care_circles c ON m.circle_id = c.id
           WHERE m.user_id = $1 AND c.terminated_at IS NULL AND m.circle_id <> $2`,
          [newOwnerId, circleId]
        );
        if (conflictRes.rows.length > 0) {
          throw new AppError(
            'ACTIVE_CIRCLE_EXISTS',
            'Recipient Family account already owns or participates in another active Care Circle',
            409
          );
        }
      }

      // 4. Verify recipient is an active member in this circle
      const memberRes = await client.query(
        'SELECT id, role_in_circle FROM care_circle_members WHERE circle_id = $1 AND user_id = $2 FOR UPDATE',
        [circleId, newOwnerId]
      );
      const recipientMember = memberRes.rows[0];
      if (!recipientMember) {
        throw new AppError('MEMBER_NOT_FOUND', 'Recipient must be an active member of this Care Circle', 400);
      }

      // 4. Update circle owner
      await client.query(
        'UPDATE care_circles SET owner_id = $1, updated_at = NOW() WHERE id = $2',
        [newOwnerId, circleId]
      );

      // 5. Update recipient's role in circle to OWNER
      await client.query(
        `UPDATE care_circle_members SET role_in_circle = 'OWNER' WHERE id = $1`,
        [recipientMember.id]
      );

      // Remove any delegated permission rows for the new owner (intrinsic authority)
      await client.query(
        'DELETE FROM circle_permissions WHERE member_id = $1',
        [recipientMember.id]
      );

      // 6. Ensure previous owner retains accurate non-owner role ('CAREGIVER' or 'MEMBER')
      const oldOwnerUserRes = await client.query('SELECT role FROM users WHERE id = $1', [currentOwnerId]);
      const previousOwnerRole = oldOwnerUserRes.rows[0]?.role === 'CAREGIVER' ? 'CAREGIVER' : 'MEMBER';
      const oldOwnerMemberRes = await client.query(
        'SELECT id FROM care_circle_members WHERE circle_id = $1 AND user_id = $2',
        [circleId, currentOwnerId]
      );
      if (oldOwnerMemberRes.rows[0]) {
        await client.query(
          `UPDATE care_circle_members SET role_in_circle = $2 WHERE id = $1`,
          [oldOwnerMemberRes.rows[0].id, previousOwnerRole]
        );
      } else {
        await client.query(
          `INSERT INTO care_circle_members (circle_id, user_id, role_in_circle, joined_at)
           VALUES ($1, $2, $3, NOW())`,
          [circleId, currentOwnerId, previousOwnerRole]
        );
      }

      await client.query(
        `INSERT INTO circle_permission_audit_logs (
           circle_id, member_id, target_user_id, actor_id, action, previous_state, new_state, reason
         ) VALUES ($1, $2, $3, $4, 'OWNERSHIP_TRANSFER', $5::jsonb, $6::jsonb, 'Care Circle ownership transferred')`,
        [
          circleId,
          recipientMember.id,
          newOwnerId,
          currentOwnerId,
          JSON.stringify({ owner_id: currentOwnerId }),
          JSON.stringify({ owner_id: newOwnerId }),
        ]
      );

      await client.query('COMMIT');

      await Promise.all([
        syncUserSocketRooms(currentOwnerId),
        syncUserSocketRooms(newOwnerId),
      ]);

      try {
        const { createInAppNotification } = await import('../notifications/notification.service');
        await createInAppNotification({
          userId: newOwnerId,
          notificationType: 'CARE_CIRCLE_OWNERSHIP',
          priority: 'MEDIUM',
          titleKey: 'notifications.ownershipTransferredTitle',
          bodyKey: 'notifications.ownershipTransferredBody',
          templateParams: {},
          title: 'Care Circle Ownership Transferred',
          body: 'You are now the Owner of your Care Circle.',
          payload: { circleId, route_hint: 'care_circle' },
        });
      } catch (_) {}

      try {
        const { io } = await import('../../server');
        io.to(`circle:${circleId}`).emit('circle:ownership_transferred', {
          circleId,
          previousOwnerId: currentOwnerId,
          newOwnerId,
          transferredAt: new Date().toISOString(),
        });
      } catch (_) {}

      return {
        success: true,
        circleId,
        previousOwnerId: currentOwnerId,
        newOwnerId,
      };
    } catch (err: any) {
      await client.query('ROLLBACK');
      if (err?.code === '23505') {
        throw new AppError(
          'ACTIVE_CIRCLE_EXISTS',
          'Recipient Family account already owns or participates in another active Care Circle',
          409
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Voluntarily leave a Care Circle (03-CARE-CIRCLE.md §13).
   * Rules:
   *   - Non-owner members can leave.
   *   - Circle Owner cannot leave without transferring ownership or terminating the Circle.
   *   - Leaves and immediately revokes permissions.
   *   - If member is a caregiver, terminates relationship and deactivates assignments.
   */
  async leaveCircle(circleId: string, userId: string) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Fetch circle
      const circleRes = await client.query(
        'SELECT id, owner_id, terminated_at FROM care_circles WHERE id = $1 FOR UPDATE',
        [circleId]
      );
      const circle = circleRes.rows[0];
      if (!circle) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Care Circle not found', 404);
      }
      if (circle.terminated_at) {
        throw new AppError('CIRCLE_TERMINATED', 'Care Circle is terminated', 400);
      }

      // Owner cannot leave without transfer or termination
      if (circle.owner_id === userId) {
        throw new AppError(
          'OWNER_CANNOT_LEAVE',
          'The Circle Owner cannot leave the Care Circle. You must transfer ownership or terminate the Care Circle.',
          400
        );
      }

      // 2. Fetch member (Patients may predate the generic membership row and exist only
      // as a Patient-Circle association, which is sufficient to leave).
      const memberRes = await client.query(
        'SELECT id, user_id, role_in_circle FROM care_circle_members WHERE circle_id = $1 AND user_id = $2 FOR UPDATE',
        [circleId, userId]
      );
      const member = memberRes.rows[0];

      const userRes = await client.query('SELECT role FROM users WHERE id = $1', [userId]);
      const userRole = userRes.rows[0]?.role;

      const assocRes = await client.query(
        'SELECT id FROM patient_circle_associations WHERE circle_id = $1 AND patient_id = $2 FOR UPDATE',
        [circleId, userId]
      );
      const hasAssociation = assocRes.rows.length > 0;

      if (!member && !hasAssociation) {
        throw new AppError('MEMBER_NOT_FOUND', 'You are not a member of this Care Circle', 404);
      }

      const isPatient = userRole === 'PATIENT' || hasAssociation;

      if (!isPatient && !member) {
        throw new AppError('MEMBER_NOT_FOUND', 'You are not a member of this Care Circle', 404);
      }

      // 3. If caregiver, terminate relationship and deactivate assignments
      await client.query(
        `UPDATE caregiver_relationships
         SET status = 'TERMINATED', ended_at = NOW(), termination_reason = 'CAREGIVER_DEPARTED'
         WHERE circle_id = $1 AND caregiver_id = $2 AND status != 'TERMINATED'`,
        [circleId, userId]
      );

      await client.query(
        `UPDATE patient_assignments
         SET is_active = FALSE
         WHERE relationship_id IN (
           SELECT id FROM caregiver_relationships WHERE circle_id = $1 AND caregiver_id = $2
         )`,
        [circleId, userId]
      );

      if (isPatient) {
        await client.query(
          `UPDATE patient_assignments
           SET is_active = FALSE
           WHERE patient_id = $1
             AND relationship_id IN (SELECT id FROM caregiver_relationships WHERE circle_id = $2)`,
          [userId, circleId]
        );
        await this.detachPatientFromSafeZones(client, circleId, userId);
        await client.query(
          `DELETE FROM patient_circle_associations WHERE circle_id = $1 AND patient_id = $2`,
          [circleId, userId]
        );
        await this.restoreCapabilitiesOnCircleExit(
          client,
          circleId,
          userId,
          userId,
          'CIRCLE_LEFT',
        );
      }

      if (member) {
        await client.query('DELETE FROM circle_permissions WHERE member_id = $1', [member.id]);
        await client.query('DELETE FROM care_circle_members WHERE id = $1', [member.id]);
      }

      await client.query('COMMIT');

      const wasCaregiver = userRole === 'CAREGIVER' || member?.role_in_circle === 'CAREGIVER';
      if (isPatient) {
        await Promise.all([
          syncUserSocketRooms(userId),
          syncCircleSocketRooms(circleId),
        ]);
      } else {
        await syncUserSocketRooms(userId);
      }

      if (wasCaregiver) {
        await emitRelationshipAccessChange(
          [userId],
          {
            type: 'RELATIONSHIP_TERMINATED',
            circleId,
            caregiverId: userId,
            reason: 'CAREGIVER_DEPARTED',
          },
          circleId
        );
      }

      try {
        const { io } = await import('../../server');
        io.to(`user:${userId}`).emit('circle:member_left', {
          circleId,
          userId,
          leftAt: new Date().toISOString(),
        });
        io.to(`circle:${circleId}`).emit('circle:member_left', {
          circleId,
          userId,
          leftAt: new Date().toISOString(),
        });
      } catch (_) {}

      return { success: true, message: 'Successfully left the Care Circle' };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

export const careCirclesService = new CareCirclesService();

