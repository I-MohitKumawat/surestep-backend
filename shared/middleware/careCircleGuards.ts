/**
 * SureStep — shared/middleware/careCircleGuards.ts
 *
 * Resource-Aware Server-Side Authorization Policy Guards.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Section 4)
 *   - docs/workflows/03-CARE-CIRCLE.md
 *   - docs/workflows/04-PATIENT-CARE.md
 *   - docs/workflows/06-CAREGIVER-RELATIONSHIP.md
 *   - docs/workflows/07-SAFETY.md
 *   - docs/workflows/08-LOCATION-AND-SAFE-ZONES.md
 */

import { Request, Response, NextFunction } from 'express';
import '../../shared/types';
import pool from '../../db/config';
import { AppError } from '../errors/AppError';
import { RelationshipType } from '../types';
import { CanonicalPermissionName } from '../../modules/care-circles/care-circles.types';
import { isValidUuid } from './validateUuid';

export interface PatientAccessContext {
  authorized: boolean;
  circleId: string | null;
  relationshipTypes: RelationshipType[];
  isOwner: boolean;
  roleInCircle: string | null;
}

export interface CircleActorContext {
  found: boolean;
  circle: any | null;
  userId: string;
  userGlobalRole: string | null;
  isOwner: boolean;
  memberId: string | null;
  roleInCircle: string | null;
  isPatientAssociated: boolean;
  caregiverRelationshipStatus: string | null;
  assignedPatientIds: string[];
  hasActiveMembership: boolean;
}

/**
 * Canonical Patient-level access resolver shared across HTTP guards and services.
 *   - PATIENT: strictly self-access only (never another Patient in same Circle).
 *   - CAREGIVER: requires ACTIVE/NOTICE_PERIOD relationship AND active assignment in non-terminated Circle.
 *   - FAMILY: requires Circle ownership or non-CAREGIVER membership in Circle coordinating the patient.
 */
export async function resolvePatientAccessContext(
  patientId: string,
  actor: { id: string; role: string },
  db: any = pool,
): Promise<PatientAccessContext> {
  if (!patientId || !actor?.id || !isValidUuid(patientId) || !isValidUuid(actor.id)) {
    return { authorized: false, circleId: null, relationshipTypes: [], isOwner: false, roleInCircle: null };
  }

  if (actor.role === 'PATIENT') {
    return {
      authorized: actor.id === patientId,
      circleId: null,
      relationshipTypes: [],
      isOwner: false,
      roleInCircle: actor.id === patientId ? 'PATIENT' : null,
    };
  }

  if (actor.role === 'CAREGIVER') {
    // Caregiver clinical access (including Caregiver Circle Owners) strictly requires
    // an ACTIVE/NOTICE_PERIOD relationship AND an active assignment for this Patient.
    const cgRes = await db.query(
      `SELECT cr.circle_id, c.owner_id
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.caregiver_id = $1
         AND pa.patient_id = $2
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND c.terminated_at IS NULL
       ORDER BY (c.owner_id = $1) DESC, pa.assigned_at DESC NULLS LAST
       LIMIT 1`,
      [actor.id, patientId],
    );
    const hit = cgRes.rows[0];
    const isOwner = Boolean(hit && hit.owner_id === actor.id);
    return {
      authorized: Boolean(hit),
      circleId: hit?.circle_id ?? null,
      relationshipTypes: hit ? ['CAREGIVER'] : [],
      isOwner,
      roleInCircle: hit ? (isOwner ? 'OWNER' : 'CAREGIVER') : null,
    };
  }

  const famRes = await db.query(
    `SELECT c.id AS circle_id, c.owner_id, m.role_in_circle
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     LEFT JOIN care_circle_members m
       ON m.circle_id = c.id AND m.user_id = $2 AND m.role_in_circle <> 'CAREGIVER'
     WHERE pca.patient_id = $1
       AND c.terminated_at IS NULL
       AND (c.owner_id = $2 OR m.user_id IS NOT NULL)
     LIMIT 1`,
    [patientId, actor.id],
  );
  const row = famRes.rows[0];
  if (!row) {
    return { authorized: false, circleId: null, relationshipTypes: [], isOwner: false, roleInCircle: null };
  }
  const isOwner = row.owner_id === actor.id || row.role_in_circle === 'OWNER';
  return {
    authorized: true,
    circleId: row.circle_id,
    relationshipTypes: [isOwner ? 'GUARDIAN' : 'FAMILY_CLOSE'],
    isOwner,
    roleInCircle: isOwner ? 'OWNER' : 'MEMBER',
  };
}

/**
 * Canonical Care Circle membership/assignment context resolver.
 * Suspended, terminated, and unassigned Caregivers are denied active Circle access
 * (unless they are legacy Circle Owners retaining Circle ownership until handover).
 */
export async function resolveCircleActorContext(
  circleId: string,
  userId: string,
  db: any = pool,
): Promise<CircleActorContext> {
  if (!isValidUuid(circleId) || !isValidUuid(userId)) {
    return {
      found: false,
      circle: null,
      userId,
      userGlobalRole: null,
      isOwner: false,
      memberId: null,
      roleInCircle: null,
      isPatientAssociated: false,
      caregiverRelationshipStatus: null,
      assignedPatientIds: [],
      hasActiveMembership: false,
    };
  }

  const circleRes = await db.query(
    'SELECT id, owner_id, terminated_at FROM care_circles WHERE id = $1',
    [circleId],
  );
  const circle = circleRes.rows[0];
  if (!circle || circle.terminated_at) {
    return {
      found: false,
      circle: null,
      userId,
      userGlobalRole: null,
      isOwner: false,
      memberId: null,
      roleInCircle: null,
      isPatientAssociated: false,
      caregiverRelationshipStatus: null,
      assignedPatientIds: [],
      hasActiveMembership: false,
    };
  }

  const [userRes, memberRes, assocRes, relRes, assignRes] = await Promise.all([
    db.query('SELECT role, is_active, deleted_at FROM users WHERE id = $1', [userId]),
    db.query('SELECT id, role_in_circle FROM care_circle_members WHERE circle_id = $1 AND user_id = $2', [circleId, userId]),
    db.query('SELECT id FROM patient_circle_associations WHERE circle_id = $1 AND patient_id = $2', [circleId, userId]),
    db.query(
      `SELECT id, status FROM caregiver_relationships
       WHERE circle_id = $1 AND caregiver_id = $2
       ORDER BY created_at DESC LIMIT 1`,
      [circleId, userId],
    ),
    db.query(
      `SELECT pa.patient_id
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       WHERE cr.circle_id = $1
         AND cr.caregiver_id = $2
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')`,
      [circleId, userId],
    ),
  ]);

  const user = userRes.rows[0];
  const member = memberRes.rows[0];
  const isOwner = circle.owner_id === userId;
  const isPatientAssociated = assocRes.rows.length > 0;
  const caregiverRelationshipStatus = relRes.rows[0]?.status ?? null;
  const assignedPatientIds = assignRes.rows.map((r: any) => r.patient_id);

  if (!user || user.is_active === false || user.deleted_at) {
    return {
      found: true,
      circle,
      userId,
      userGlobalRole: user?.role ?? null,
      isOwner: false,
      memberId: null,
      roleInCircle: null,
      isPatientAssociated: false,
      caregiverRelationshipStatus,
      assignedPatientIds: [],
      hasActiveMembership: false,
    };
  }

  let hasActiveMembership = false;
  let roleInCircle: string | null = null;

  if (user.role === 'PATIENT' || isPatientAssociated) {
    hasActiveMembership = isPatientAssociated;
    roleInCircle = isPatientAssociated ? 'PATIENT' : null;
  } else if (user.role === 'CAREGIVER') {
    const hasMemberRow = Boolean(member);
    const hasAssignedRel =
      (caregiverRelationshipStatus === 'ACTIVE' || caregiverRelationshipStatus === 'NOTICE_PERIOD') &&
      assignedPatientIds.length > 0;
    hasActiveMembership = isOwner || hasMemberRow || hasAssignedRel;
    roleInCircle = isOwner ? 'OWNER' : (hasActiveMembership ? (member?.role_in_circle || 'CAREGIVER') : null);
  } else {
    hasActiveMembership = isOwner || (Boolean(member) && member.role_in_circle !== 'CAREGIVER');
    roleInCircle = isOwner ? 'OWNER' : (hasActiveMembership ? member?.role_in_circle ?? 'MEMBER' : null);
  }

  return {
    found: true,
    circle,
    userId,
    userGlobalRole: user.role,
    isOwner,
    memberId: member?.id ?? null,
    roleInCircle,
    isPatientAssociated,
    caregiverRelationshipStatus,
    assignedPatientIds,
    hasActiveMembership,
  };
}

/**
 * 1. requireCircleMembership
 * Asserts the authenticated caller is an active member, associated patient, or actively
 * assigned caregiver in :circleId. Suspended, terminated, and unassigned caregivers are denied.
 */
export function requireCircleMembership(circleIdParam = 'circleId') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const circleId = req.params[circleIdParam] || req.body[circleIdParam];
      const userId = req.user?.id;

      if (!circleId || !userId) {
        throw new AppError('UNAUTHORIZED', 'Authentication and Circle context required', 401);
      }

      const ctx = await resolveCircleActorContext(circleId, userId);
      if (!ctx.found) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
      }
      if (!ctx.hasActiveMembership) {
        throw new AppError(
          'ACCESS_DENIED',
          ctx.userGlobalRole === 'CAREGIVER'
            ? 'Caregiver requires an active relationship and patient assignment for this Care Circle'
            : 'You do not belong to this Care Circle',
          403,
        );
      }

      (req as any).circle = ctx.circle;
      (req as any).roleInCircle = ctx.roleInCircle;
      (req as any).circleActorContext = ctx;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * 2. requireCircleOwner
 * Asserts the caller is the intrinsic Circle Owner.
 */
export function requireCircleOwner(circleIdParam = 'circleId') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const circleId = req.params[circleIdParam] || req.body[circleIdParam];
      const userId = req.user?.id;

      if (!circleId || !userId) {
        throw new AppError('UNAUTHORIZED', 'Authentication and Circle context required', 401);
      }

      const circleRes = await pool.query(
        'SELECT id, owner_id, terminated_at FROM care_circles WHERE id = $1',
        [circleId]
      );
      const circle = circleRes.rows[0];
      if (!circle || circle.terminated_at) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
      }

      if (circle.owner_id !== userId) {
        throw new AppError('OWNER_ONLY', 'This operation is restricted strictly to the Circle Owner', 403);
      }

      (req as any).circle = circle;
      (req as any).roleInCircle = 'OWNER';
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * 3. requireCirclePermission
 * Asserts caller is Circle Owner OR a FAMILY member holding the canonical permission.
 * Patients and non-owner Caregivers cannot hold administrative Circle permissions.
 */
export function requireCirclePermission(
  permissionName: CanonicalPermissionName,
  circleIdParam = 'circleId',
  patientIdParam?: string,
) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const circleId = req.params[circleIdParam] || req.body[circleIdParam];
      const userId = req.user?.id;

      if (!circleId || !userId) {
        throw new AppError('UNAUTHORIZED', 'Authentication and Circle context required', 401);
      }

      const ctx = await resolveCircleActorContext(circleId, userId);
      if (!ctx.found) {
        throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
      }

      // Patients can never exercise Circle admin permissions
      if (ctx.userGlobalRole === 'PATIENT' || ctx.isPatientAssociated) {
        throw new AppError(
          'PERMISSION_DENIED',
          `You require the "${permissionName}" permission to perform this action`,
          403,
        );
      }

      // Non-Caregiver Circle Owner has intrinsic authority
      if (ctx.isOwner && ctx.userGlobalRole !== 'CAREGIVER') {
        (req as any).circle = ctx.circle;
        (req as any).roleInCircle = 'OWNER';
        (req as any).circleActorContext = ctx;
        return next();
      }

      // Caregiver Circle Owner has intrinsic administrative authority in their own Circle
      // (invitations, membership, caregiver relationships, permission delegation, searching care),
      // while routine & memory access still enforce patient agreement & assignment rules.
      if (
        ctx.isOwner &&
        ctx.userGlobalRole === 'CAREGIVER' &&
        permissionName !== 'Manage Routines' &&
        permissionName !== 'Manage Patient Memories'
      ) {
        (req as any).circle = ctx.circle;
        (req as any).roleInCircle = 'OWNER';
        (req as any).circleActorContext = ctx;
        return next();
      }

      // Non-routine permissions are strictly restricted to FAMILY members
      if (ctx.userGlobalRole !== 'FAMILY' && permissionName !== 'Manage Routines') {
        throw new AppError(
          'PERMISSION_DENIED',
          `You require the "${permissionName}" permission to perform this action`,
          403,
        );
      }

      if (permissionName === 'Manage Routines' && ctx.userGlobalRole === 'CAREGIVER') {
        const patientId = patientIdParam ? (req.params[patientIdParam] || req.body?.[patientIdParam]) : null;
        if (!patientId || !ctx.assignedPatientIds.includes(patientId)) {
          throw new AppError(
            'PERMISSION_DENIED',
            'Caregivers require an active patient assignment and patient-scoped "Manage Routines" permission',
            403,
          );
        }
        const cgPermRes = await pool.query(
          `SELECT p.id FROM circle_permissions p
           JOIN care_circle_members m ON p.member_id = m.id
           WHERE m.circle_id = $1 AND m.user_id = $2
             AND p.permission_name = 'Manage Routines'
             AND p.patient_id = $3
             AND p.granted_by <> $2
           LIMIT 1`,
          [circleId, userId, patientId],
        );
        if (cgPermRes.rows.length === 0) {
          throw new AppError(
            'PERMISSION_DENIED',
            `You require the "${permissionName}" permission to perform this action`,
            403,
          );
        }
        (req as any).circle = ctx.circle;
        (req as any).circleActorContext = ctx;
        return next();
      }

      // Family delegated permission check (Circle-scoped, never Caregiver or Patient)
      const permRes = await pool.query(
        `SELECT p.id FROM circle_permissions p
         JOIN care_circle_members m ON p.member_id = m.id
         JOIN users u ON u.id = m.user_id
         WHERE m.circle_id = $1 AND m.user_id = $2
           AND p.permission_name = $3
           AND p.patient_id IS NULL
           AND u.role = 'FAMILY'
           AND m.role_in_circle <> 'CAREGIVER'`,
        [circleId, userId, permissionName],
      );

      if (permRes.rows.length === 0) {
        throw new AppError(
          'PERMISSION_DENIED',
          `You require the "${permissionName}" permission to perform this action`,
          403
        );
      }

      (req as any).circle = ctx.circle;
      (req as any).circleActorContext = ctx;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * 4. requireActivePatientAssignment
 * Scopes to :patientId.
 * For Caregivers: requires an ACTIVE or NOTICE_PERIOD relationship AND an active patient assignment.
 * For Family: requires membership in the Circle that coordinates the patient.
 * For Patients: requires caller === patientId.
 */
export function requireActivePatientAssignment(patientIdParam = 'patientId') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = req.params[patientIdParam] || req.body[patientIdParam];
      const user = req.user;

      if (!patientId || !user) {
        throw new AppError('UNAUTHORIZED', 'Authentication and Patient context required', 401);
      }

      const access = await resolvePatientAccessContext(patientId, { id: user.id, role: user.role });
      if (access.authorized) {
        return next();
      }

      if (user.role === 'CAREGIVER') {
        throw new AppError(
          'CAREGIVER_NOT_ASSIGNED',
          'Caregiver lacks an active relationship and patient assignment for this patient',
          403
        );
      }

      throw new AppError('NOT_AUTHORIZED_FOR_PATIENT', 'You are not authorized to access this patient', 403);
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Canonical routine-definition authorization policy.
 * Invariant:
 *   - Self-managed Patient (can_manage_own_routines = TRUE): allowed for self only. Assisted: forbidden.
 *   - Family Circle Owner (FAMILY role): allowed for Patients associated with their Circle.
 *   - Non-owner Family Member: requires Circle-scoped 'Manage Routines' permission in circle_permissions.
 *     Without 'Manage Routines', Family members may still view and complete occurrences.
 *   - Professional Caregiver: allowed ONLY when all 5 conditions hold:
 *       1. Active patient access (ACTIVE or NOTICE_PERIOD relationship + active assignment for patientId).
 *       2. Active Care Circle membership in that patient's Circle.
 *       3. Explicit 'Manage Routines' permission in circle_permissions scoped strictly to patientId.
 *       4. Granted by an authorized non-self actor (never self-granted, never intrinsic from Circle ownership).
 *       5. Membership, relationship, assignment, and permission have not been revoked.
 */
async function assertRoutineDefinitionAuthority(
  user: NonNullable<Request['user']>,
  patientId: string
): Promise<void> {
  if (!isValidUuid(patientId)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid patient UUID format', 422);
  }

  if (user.role === 'CAREGIVER') {
    const caregiverPermCheck = await pool.query(
      `SELECT 1
       FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       JOIN caregiver_relationships cr ON cr.circle_id = c.id AND cr.caregiver_id = $1
       JOIN patient_assignments pa ON pa.relationship_id = cr.id AND pa.patient_id = pca.patient_id
       LEFT JOIN patient_profiles pp ON pp.user_id = pca.patient_id
       WHERE pca.patient_id = $2
         AND c.terminated_at IS NULL
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND pa.is_active = TRUE
         AND (
           EXISTS (
             SELECT 1
             FROM care_circle_members m
             JOIN circle_permissions p ON p.member_id = m.id
             WHERE m.circle_id = c.id
               AND m.user_id = $1
               AND p.permission_name = 'Manage Routines'
               AND p.granted_by <> $1
               AND p.patient_id = $2
           )
           OR (
             c.owner_id = $1
             AND COALESCE(pp.care_mode, CASE WHEN pp.onboarding_source = 'FAMILY' THEN 'ASSISTED' ELSE 'SELF' END) = 'ASSISTED'
             AND COALESCE(pp.can_manage_own_routines, pp.onboarding_source <> 'FAMILY') = FALSE
           )
         )
       LIMIT 1`,
      [user.id, patientId]
    );

    if (caregiverPermCheck.rows.length === 0) {
      throw new AppError(
        'CAREGIVER_ROUTINE_CRUD_FORBIDDEN',
        'Caregiver lacks active assignment and Patient-agreed or delegated "Manage Routines" authority for this patient',
        403
      );
    }

    return;
  }

  // Patient self-management check: Self-managed allowed, Assisted forbidden.
  // A Patient must never fall through to family/Circle authorization for another Patient.
  if (user.role === 'PATIENT') {
    if (user.id !== patientId) {
      throw new AppError(
        'CARE_PLAN_ADMIN_FORBIDDEN',
        'Only authorized Family Members can administer routine configurations',
        403
      );
    }

    const profileRes = await pool.query(
      `SELECT onboarding_source, care_mode, can_manage_own_routines
       FROM patient_profiles
       WHERE user_id = $1`,
      [user.id]
    );
    const profile = profileRes.rows[0];
    const canManageOwnRoutines = profile
      ? (profile.can_manage_own_routines !== undefined && profile.can_manage_own_routines !== null
          ? Boolean(profile.can_manage_own_routines)
          : profile.onboarding_source !== 'FAMILY')
      : false;

    if (!canManageOwnRoutines) {
      throw new AppError(
        'ASSISTED_PATIENT_ROUTINE_CRUD_FORBIDDEN',
        'Routine configuration is currently managed by your care circle. You can still view and complete your daily routines.',
        403
      );
    }

    return;
  }

  // Authorized Family Member in patient's Circle:
  // Circle Owner has intrinsic authority; non-owner Family Members require Circle-scoped 'Manage Routines'.
  const familyCheck = await pool.query(
    `SELECT c.id
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     WHERE pca.patient_id = $1 AND c.terminated_at IS NULL
       AND (
         c.owner_id = $2
         OR EXISTS (
           SELECT 1
           FROM care_circle_members m
           JOIN users u ON u.id = m.user_id
           JOIN circle_permissions p ON p.member_id = m.id
           WHERE m.circle_id = c.id
             AND m.user_id = $2
             AND u.role = 'FAMILY'
             AND m.role_in_circle <> 'CAREGIVER'
             AND p.permission_name = 'Manage Routines'
             AND p.patient_id IS NULL
         )
       )`,
    [patientId, user.id]
  );

  if (familyCheck.rows.length === 0) {
    throw new AppError(
      'CARE_PLAN_ADMIN_FORBIDDEN',
      'Only Circle Owners or Family members with "Manage Routines" permission can administer routine configurations',
      403
    );
  }
}

/**
 * 5. requireRoutineDefinitionCRUDAuthority
 * Patient-scoped variant of the canonical routine-definition policy.
 */
export function requireRoutineDefinitionCRUDAuthority(patientIdParam = 'patientId') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = req.params[patientIdParam] || req.body[patientIdParam];
      const user = req.user;

      if (!patientId || !user) {
        throw new AppError('UNAUTHORIZED', 'Authentication and Patient context required', 401);
      }

      await assertRoutineDefinitionAuthority(user, patientId);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * 6. requireRoutineSignOffAuthority
 * Routine occurrence sign-off / care participation (04-PATIENT-CARE.md §3, §12, §14):
 *   - Patient themselves
 *   - Authorized Family Member coordinating care
 *   - Assigned Professional Caregiver (active relationship / notice period + active patient assignment)
 */
export function requireRoutineSignOffAuthority(patientIdParam = 'patientId') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = req.params[patientIdParam] || req.body[patientIdParam];
      const user = req.user;

      if (!patientId || !user) {
        throw new AppError('UNAUTHORIZED', 'Authentication and Patient context required', 401);
      }

      const access = await resolvePatientAccessContext(patientId, { id: user.id, role: user.role });
      if (access.authorized) {
        return next();
      }

      if (user.role === 'CAREGIVER') {
        throw new AppError(
          'CAREGIVER_NOT_ASSIGNED',
          'Caregiver must hold an active relationship and patient assignment to sign off routines',
          403
        );
      }

      throw new AppError('FORBIDDEN', 'Not authorized to sign off routine occurrences for this patient', 403);
    } catch (err) {
      next(err);
    }
  };
}

/**
 * 6b. requireOccurrenceSignOffAuthority
 * Direct occurrence sign-off authorization guard.
 * Loads the occurrence, derives its patient, and independently authorizes the caller via
 * the shared `resolvePatientAccessContext`.
 */
export function requireOccurrenceSignOffAuthority(occurrenceIdParam = 'occurrenceId') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const occurrenceId = req.params[occurrenceIdParam] || req.body[occurrenceIdParam];
      const user = req.user;

      if (!occurrenceId || !user) {
        throw new AppError('UNAUTHORIZED', 'Authentication and occurrence context required', 401);
      }

      // 1. Fetch occurrence to derive patient_id
      const occRes = await pool.query(
        'SELECT id, routine_id, patient_id FROM routine_occurrences WHERE id = $1',
        [occurrenceId]
      );
      const occ = occRes.rows[0];
      if (!occ) {
        throw new AppError('NOT_FOUND', 'Routine occurrence not found', 404);
      }

      const patientId = occ.patient_id;
      req.params.patientId = patientId;
      req.params.routineId = occ.routine_id;

      const access = await resolvePatientAccessContext(patientId, { id: user.id, role: user.role });
      if (access.authorized) {
        return next();
      }

      if (user.role === 'CAREGIVER') {
        throw new AppError(
          'CAREGIVER_NOT_ASSIGNED',
          'Caregiver must hold an active relationship and patient assignment to sign off routines',
          403
        );
      }

      throw new AppError('FORBIDDEN', 'Not authorized to sign off routine occurrences for this patient', 403);
    } catch (err) {
      next(err);
    }
  };
}

/**
 * 7. requireSafeZoneManagementAuthority
 * Invariant (TARGET_ARCHITECTURE.md §3.5, §4.3):
 *   Safe Zone CRUD is strictly Circle Owner only in V1. Non-Owner members and caregivers
 *   receive 403 Forbidden. No delegatable permission exists for Safe Zone management.
 */
export function requireSafeZoneManagementAuthority(circleIdParam = 'circleId') {
  return requireCircleOwner(circleIdParam);
}

/**
 * 8. requireAlertResolutionAuthority
 * Invariant (TARGET_ARCHITECTURE.md §3.6, §4.3):
 *   Resolving a safety alert is strictly Circle Owner only in V1.
 */
export function requireAlertResolutionAuthority(circleIdParam = 'circleId') {
  return requireCircleOwner(circleIdParam);
}

/**
 * 9. requirePatientMemoryManagementAuthority
 * Invariant (09-MEMORIES-AND-ACTIVITIES.md §5; TARGET_ARCHITECTURE.md §3.7, §4.2):
 *   Memory creation, editing, and deletion are controlled strictly by Circle Owner
 *   or Circle members holding the delegated canonical permission 'Manage Patient Memories'.
 *   Caregivers (even assigned) receive 403.
 *   Arbitrary Circle members without the permission receive 403.
 */
export function requirePatientMemoryManagementAuthority(patientIdParam = 'patientId') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = req.params[patientIdParam] || req.body[patientIdParam];
      const user = req.user;

      if (!patientId || !user) {
        throw new AppError('UNAUTHORIZED', 'Authentication and Patient context required', 401);
      }
      if (!isValidUuid(patientId)) {
        throw new AppError('VALIDATION_ERROR', 'Invalid patient UUID format', 422);
      }

      // Patients never hold Care Circle administration permissions for memories.
      if (user.role === 'PATIENT') {
        throw new AppError(
          'MEMORY_MANAGEMENT_FORBIDDEN',
          'Only Circle Owners or members holding "Manage Patient Memories" permission can manage memories',
          403
        );
      }

      // Check Care Circle membership and permissions
      const circleRes = await pool.query(
        `SELECT c.id, c.owner_id
         FROM patient_circle_associations pca
         JOIN care_circles c ON pca.circle_id = c.id
         WHERE pca.patient_id = $1 AND c.terminated_at IS NULL`,
        [patientId]
      );

      if (circleRes.rows.length > 0) {
        const circle = circleRes.rows[0];

        if (user.role === 'CAREGIVER') {
          // Non-owner Caregivers cannot manage memories; Caregiver Owners require BOTH
          // active assignment AND explicit Patient-approved memory consent inside their owned Circle.
          if (circle.owner_id === user.id) {
            const cgMemCheck = await pool.query(
              `SELECT 1
               FROM patient_assignments pa
               JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
               JOIN care_circles c ON cr.circle_id = c.id
               JOIN patient_owner_care_agreements poca
                 ON poca.circle_id = c.id
                AND poca.patient_id = pa.patient_id
                AND poca.caregiver_owner_id = $1
               WHERE cr.circle_id = $2
                 AND cr.caregiver_id = $1
                 AND pa.patient_id = $3
                 AND pa.is_active = TRUE
                 AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
                 AND c.terminated_at IS NULL
                 AND poca.status = 'ACCEPTED'
                 AND poca.allow_memory_management = TRUE
               LIMIT 1`,
              [user.id, circle.id, patientId],
            );
            if (cgMemCheck.rows.length > 0) {
              (req as any).circle = circle;
              (req as any).roleInCircle = 'OWNER';
              return next();
            }
          }

          throw new AppError(
            'MEMORY_MANAGEMENT_FORBIDDEN',
            'Caregiver lacks active assignment and Patient-approved memory management consent in this Circle',
            403
          );
        }

        // 1. Family Circle Owner has intrinsic authority
        if (circle.owner_id === user.id) {
          (req as any).circle = circle;
          (req as any).roleInCircle = 'OWNER';
          return next();
        }

        // 2. Check delegated canonical permission 'Manage Patient Memories' (FAMILY only)
        const permCheck = await pool.query(
          `SELECT 1 FROM circle_permissions p
           JOIN care_circle_members m ON p.member_id = m.id
           JOIN users u ON u.id = m.user_id
           WHERE m.circle_id = $1 AND m.user_id = $2
             AND p.permission_name = 'Manage Patient Memories'
             AND p.patient_id IS NULL
             AND u.role = 'FAMILY'
             AND m.role_in_circle <> 'CAREGIVER'`,
          [circle.id, user.id]
        );

        if (permCheck.rows.length > 0) {
          (req as any).circle = circle;
          return next();
        }

        throw new AppError(
          'MEMORY_MANAGEMENT_FORBIDDEN',
          'Only Circle Owners or members holding "Manage Patient Memories" permission can manage memories',
          403
        );
      }

      throw new AppError(
        'MEMORY_MANAGEMENT_FORBIDDEN',
        'Only Circle Owners or members holding "Manage Patient Memories" permission can manage memories',
        403
      );
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Voluntary patient activity recording guard.
 * Both self-managed and assisted patients sign in as PATIENT with user.id === patientId.
 * Family members, caregivers, and other patients cannot fabricate attempts on a patient's behalf.
 */
export function requirePatientActivityOwner(patientIdParam = 'patientId') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = req.params[patientIdParam] || req.body?.[patientIdParam];
      const user = req.user;

      if (!patientId || !user) {
        throw new AppError('UNAUTHORIZED', 'Authentication and Patient context required', 401);
      }

      if (user.role === 'PATIENT' && user.id === patientId) {
        return next();
      }

      throw new AppError(
        'NOT_AUTHORIZED_FOR_PATIENT',
        'Only the signed-in Patient may record their own voluntary activity attempts',
        403,
      );
    } catch (err) {
      next(err);
    }
  };
}
