"use strict";
/**
 * SureStep — modules/care-circles/permissions.service.ts
 *
 * Canonical Delegated Permissions Service.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.2, 4.1, 4.2)
 *   - docs/workflows/03-CARE-CIRCLE.md (Sections 9, 10)
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.permissionsService = exports.PermissionsService = void 0;
const config_1 = __importDefault(require("../../db/config"));
const AppError_1 = require("../../shared/errors/AppError");
const care_circles_types_1 = require("./care-circles.types");
class PermissionsService {
    async assertPatientsInCircle(circleId, patientIds, db = config_1.default) {
        if (patientIds.length === 0)
            return;
        const assocRes = await db.query(`SELECT patient_id FROM patient_circle_associations
       WHERE circle_id = $1 AND patient_id = ANY($2::uuid[])`, [circleId, patientIds]);
        const valid = new Set(assocRes.rows.map((r) => r.patient_id));
        for (const pid of patientIds) {
            if (!valid.has(pid)) {
                throw new AppError_1.AppError('PATIENT_NOT_IN_CIRCLE', 'Permission patient scope must refer to a patient associated with this Care Circle', 400);
            }
        }
    }
    async assertCaregiverAssignmentsInCircle(circleId, caregiverUserId, patientIds, db = config_1.default) {
        for (const pid of patientIds) {
            const assignRes = await db.query(`SELECT pa.id
         FROM patient_assignments pa
         JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
         JOIN care_circles c ON cr.circle_id = c.id
         WHERE cr.caregiver_id = $1
           AND pa.patient_id = $2
           AND cr.circle_id = $3
           AND pa.is_active = TRUE
           AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
           AND c.terminated_at IS NULL
         LIMIT 1`, [caregiverUserId, pid, circleId]);
            if (assignRes.rows.length === 0) {
                throw new AppError_1.AppError('CAREGIVER_ASSIGNMENT_REQUIRED', 'Caregiver must have an active patient assignment in this Care Circle for each selected patient', 403);
            }
        }
    }
    async getActorPermissionRows(circleId, actorId, db = config_1.default) {
        const res = await db.query(`SELECT p.permission_name, p.patient_id FROM circle_permissions p
       JOIN care_circle_members m ON p.member_id = m.id
       WHERE m.circle_id = $1 AND m.user_id = $2`, [circleId, actorId]);
        return res.rows;
    }
    assertActorRoutineScope(actorRows, changedPatientIds, touchesGlobalGrant, errorCode, message) {
        const routineRows = actorRows.filter((r) => r.permission_name === 'Manage Routines');
        if (routineRows.some((r) => !r.patient_id)) {
            return;
        }
        if (touchesGlobalGrant) {
            throw new AppError_1.AppError(errorCode, message, 403);
        }
        const allowedPatients = new Set(routineRows.map((r) => r.patient_id).filter(Boolean));
        for (const pid of changedPatientIds) {
            if (!allowedPatients.has(pid)) {
                throw new AppError_1.AppError(errorCode, message, 403);
            }
        }
    }
    /**
     * Grant a canonical delegated permission to a Circle member.
     * Invariants (03-CARE-CIRCLE.md §9):
     *   - Strictly the canonical permissions can be delegated.
     *   - Owner authority is intrinsic; no permission rows for Owner.
     *   - A member with 'Manage Member Permissions' cannot grant permissions to themselves.
     *   - A member cannot grant a permission that the granting actor does not possess.
     *   - Only the Circle Owner can grant 'Manage Member Permissions' itself.
     *   - Optional `patientId` restricts 'Manage Routines' to one associated patient.
     */
    async grantPermission(circleId, actorId, targetMemberId, permissionName, patientId) {
        // 1. Validate permission name
        if (!care_circles_types_1.CANONICAL_PERMISSIONS.includes(permissionName)) {
            throw new AppError_1.AppError('INVALID_PERMISSION', `"${permissionName}" is not one of the canonical delegatable permissions`, 400);
        }
        const scopedPatientId = permissionName === 'Manage Routines' && patientId ? patientId : null;
        if (patientId && permissionName !== 'Manage Routines') {
            throw new AppError_1.AppError('INVALID_PERMISSION_SCOPE', 'Patient scoping is only valid for "Manage Routines"', 400);
        }
        // 2. Fetch Circle and Owner
        const circleRes = await config_1.default.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
        const circle = circleRes.rows[0];
        if (!circle || circle.terminated_at) {
            throw new AppError_1.AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
        }
        if (scopedPatientId) {
            await this.assertPatientsInCircle(circleId, [scopedPatientId]);
        }
        // 3. Fetch target member
        const targetRes = await config_1.default.query('SELECT id, user_id, role_in_circle FROM care_circle_members WHERE id = $1 AND circle_id = $2', [targetMemberId, circleId]);
        const targetMember = targetRes.rows[0];
        if (!targetMember) {
            throw new AppError_1.AppError('MEMBER_NOT_FOUND', 'Target member not found in this Care Circle', 404);
        }
        // Target cannot be the Circle Owner (Owner authority is intrinsic)
        if (targetMember.role_in_circle === 'OWNER' || targetMember.user_id === circle.owner_id) {
            throw new AppError_1.AppError('OWNER_INTRINSIC_AUTHORITY', 'Circle Owner has intrinsic authority and does not receive permission rows', 400);
        }
        const targetUserRes = await config_1.default.query('SELECT role FROM users WHERE id = $1', [targetMember.user_id]);
        const targetUserRole = targetUserRes.rows[0]?.role;
        if (targetUserRole === 'PATIENT') {
            throw new AppError_1.AppError('PATIENT_PERMISSIONS_FORBIDDEN', 'Patients cannot receive delegated Circle administration permissions', 400);
        }
        const isCaregiverTarget = targetMember.role_in_circle === 'CAREGIVER' || targetUserRole === 'CAREGIVER';
        if (permissionName === 'Manage Routines' && isCaregiverTarget && !scopedPatientId) {
            throw new AppError_1.AppError('PATIENT_SCOPE_REQUIRED', 'Patient scope ("patientId") is required when granting "Manage Routines" to a caregiver', 400);
        }
        if (permissionName === 'Manage Routines' && isCaregiverTarget && scopedPatientId) {
            await this.assertCaregiverAssignmentsInCircle(circleId, targetMember.user_id, [scopedPatientId]);
        }
        // 4. Verify granting actor authority
        const isOwner = actorId === circle.owner_id;
        if (!isOwner) {
            // Actor is a delegated member
            // Rule: Member cannot grant permissions to themselves
            if (actorId === targetMember.user_id) {
                throw new AppError_1.AppError('SELF_GRANT_FORBIDDEN', 'A member cannot grant permissions to themselves', 403);
            }
            // Rule: Only the Owner can grant 'Manage Member Permissions'
            if (permissionName === 'Manage Member Permissions') {
                throw new AppError_1.AppError('OWNER_ONLY_PERMISSION', 'Only the Circle Owner can grant "Manage Member Permissions"', 403);
            }
            // Rule: Actor must hold 'Manage Member Permissions'
            const actorRows = await this.getActorPermissionRows(circleId, actorId);
            const actorPerms = actorRows.map((r) => r.permission_name);
            if (!actorPerms.includes('Manage Member Permissions')) {
                throw new AppError_1.AppError('FORBIDDEN', 'Only the Circle Owner or a member with "Manage Member Permissions" can grant permissions', 403);
            }
            // Rule: A member cannot grant a permission that the granting actor does not possess
            if (!actorPerms.includes(permissionName)) {
                throw new AppError_1.AppError('CANNOT_GRANT_UNHELD_PERMISSION', `Cannot grant "${permissionName}" because you do not hold this permission yourself`, 403);
            }
            if (permissionName === 'Manage Routines') {
                this.assertActorRoutineScope(actorRows, scopedPatientId ? [scopedPatientId] : [], !scopedPatientId, 'CANNOT_GRANT_OUTSIDE_PATIENT_SCOPE', 'Cannot grant "Manage Routines" outside your authorized patient scope');
            }
        }
        // 5. Insert permission record (supporting both Circle-wide and per-patient Manage Routines)
        const insertRes = scopedPatientId
            ? await config_1.default.query(`INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (member_id, permission_name, patient_id) WHERE patient_id IS NOT NULL
           DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = NOW()
           RETURNING *`, [targetMemberId, permissionName, scopedPatientId, actorId])
            : await config_1.default.query(`INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by)
           VALUES ($1, $2, NULL, $3)
           ON CONFLICT (member_id, permission_name) WHERE patient_id IS NULL
           DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = NOW()
           RETURNING *`, [targetMemberId, permissionName, actorId]);
        await this.notifyPermissionsChanged(circleId, targetMemberId, targetMember.user_id);
        return insertRes.rows[0];
    }
    /**
     * Revoke a canonical delegated permission.
     * Invariants (03-CARE-CIRCLE.md §10):
     *   - Only Circle Owner can revoke 'Manage Member Permissions'.
     *   - Circle Owner or member with 'Manage Member Permissions' can revoke other permissions
     *     they hold themselves.
     *   - A delegate cannot modify their own permissions.
     *   - Revocation takes effect immediately.
     */
    async revokePermission(circleId, actorId, targetMemberId, permissionName, patientId) {
        if (!care_circles_types_1.CANONICAL_PERMISSIONS.includes(permissionName)) {
            throw new AppError_1.AppError('INVALID_PERMISSION', `"${permissionName}" is not one of the canonical delegatable permissions`, 400);
        }
        const circleRes = await config_1.default.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
        const circle = circleRes.rows[0];
        if (!circle || circle.terminated_at) {
            throw new AppError_1.AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
        }
        const targetRes = await config_1.default.query(`SELECT m.id, m.user_id, m.role_in_circle, u.role as user_role
       FROM care_circle_members m
       JOIN users u ON u.id = m.user_id
       WHERE m.id = $1 AND m.circle_id = $2`, [targetMemberId, circleId]);
        const targetMember = targetRes.rows[0];
        if (!targetMember) {
            throw new AppError_1.AppError('MEMBER_NOT_FOUND', 'Target member not found in this Care Circle', 404);
        }
        if (targetMember.role_in_circle === 'OWNER' || targetMember.user_id === circle.owner_id) {
            throw new AppError_1.AppError('OWNER_INTRINSIC_AUTHORITY', 'Circle Owner authority is intrinsic and cannot be revoked', 400);
        }
        if (targetMember.user_role === 'PATIENT') {
            throw new AppError_1.AppError('PATIENT_PERMISSIONS_FORBIDDEN', 'Patients cannot hold delegated Circle administration permissions', 400);
        }
        const isOwner = actorId === circle.owner_id;
        if (!isOwner) {
            if (targetMember.user_id === actorId) {
                throw new AppError_1.AppError('SELF_GRANT_FORBIDDEN', 'A member cannot modify their own permissions', 403);
            }
            if (permissionName === 'Manage Member Permissions') {
                throw new AppError_1.AppError('OWNER_ONLY_PERMISSION', 'Only the Circle Owner can revoke "Manage Member Permissions"', 403);
            }
            const actorRows = await this.getActorPermissionRows(circleId, actorId);
            const actorPerms = actorRows.map((row) => row.permission_name);
            if (!actorPerms.includes('Manage Member Permissions')) {
                throw new AppError_1.AppError('FORBIDDEN', 'Only the Circle Owner or a member with "Manage Member Permissions" can revoke permissions', 403);
            }
            if (!actorPerms.includes(permissionName)) {
                throw new AppError_1.AppError('CANNOT_REVOKE_UNHELD_PERMISSION', `Cannot revoke "${permissionName}" because you do not hold this permission yourself`, 403);
            }
            if (permissionName === 'Manage Routines') {
                this.assertActorRoutineScope(actorRows, patientId ? [patientId] : [], !patientId, 'CANNOT_REVOKE_OUTSIDE_PATIENT_SCOPE', 'Cannot revoke "Manage Routines" outside your authorized patient scope');
            }
        }
        const delRes = patientId
            ? await config_1.default.query(`DELETE FROM circle_permissions
           WHERE member_id = $1 AND permission_name = $2 AND patient_id = $3 RETURNING id`, [targetMemberId, permissionName, patientId])
            : await config_1.default.query(`DELETE FROM circle_permissions WHERE member_id = $1 AND permission_name = $2 RETURNING id`, [targetMemberId, permissionName]);
        if (delRes.rows.length > 0) {
            await this.notifyPermissionsChanged(circleId, targetMemberId, targetMember.user_id);
        }
        return { success: true, revoked: delRes.rows.length > 0 };
    }
    /**
     * Check if a user holds a specific canonical permission in a Care Circle.
     * Owner has intrinsic authority for all 4 canonical operations.
     */
    async hasPermission(circleId, userId, permissionName, patientId) {
        const circleRes = await config_1.default.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
        const circle = circleRes.rows[0];
        if (!circle || circle.terminated_at) {
            return false;
        }
        const userRes = await config_1.default.query('SELECT role FROM users WHERE id = $1', [userId]);
        const userRole = userRes.rows[0]?.role;
        // Owner has intrinsic authority, except a Caregiver Owner never gains
        // 'Manage Routines' without an explicit delegated permission row.
        if (circle.owner_id === userId && !(permissionName === 'Manage Routines' && userRole === 'CAREGIVER')) {
            return true;
        }
        // Caregiver routine management is strictly patient-scoped (never Circle-wide).
        if (permissionName === 'Manage Routines' && userRole === 'CAREGIVER' && !patientId) {
            return false;
        }
        // Check delegated permission row. Patients never hold delegated Circle authority.
        const permRes = patientId
            ? userRole === 'CAREGIVER' && permissionName === 'Manage Routines'
                ? await config_1.default.query(`SELECT p.id FROM circle_permissions p
             JOIN care_circle_members m ON p.member_id = m.id
             JOIN users u ON u.id = m.user_id
             WHERE m.circle_id = $1 AND m.user_id = $2 AND p.permission_name = $3
               AND u.role <> 'PATIENT'
               AND p.patient_id = $4`, [circleId, userId, permissionName, patientId])
                : await config_1.default.query(`SELECT p.id FROM circle_permissions p
             JOIN care_circle_members m ON p.member_id = m.id
             JOIN users u ON u.id = m.user_id
             WHERE m.circle_id = $1 AND m.user_id = $2 AND p.permission_name = $3
               AND u.role <> 'PATIENT'
               AND (p.patient_id IS NULL OR p.patient_id = $4)`, [circleId, userId, permissionName, patientId])
            : await config_1.default.query(`SELECT p.id FROM circle_permissions p
           JOIN care_circle_members m ON p.member_id = m.id
           JOIN users u ON u.id = m.user_id
           WHERE m.circle_id = $1 AND m.user_id = $2 AND p.permission_name = $3
             AND u.role <> 'PATIENT'`, [circleId, userId, permissionName]);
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
    async setMemberPermissions(circleId, actorId, targetMemberId, permissions, routinePatientIds) {
        if (!Array.isArray(permissions)) {
            throw new AppError_1.AppError('INVALID_PERMISSIONS', 'Permissions must be an array', 400);
        }
        for (const perm of permissions) {
            if (!care_circles_types_1.CANONICAL_PERMISSIONS.includes(perm)) {
                throw new AppError_1.AppError('INVALID_PERMISSION', `"${perm}" is not one of the canonical delegatable permissions`, 400);
            }
        }
        const normalizedRoutinePatients = Array.isArray(routinePatientIds)
            ? [...new Set(routinePatientIds.filter((id) => typeof id === 'string' && id.trim().length > 0))]
            : null;
        let notifyTargetUserId = '';
        let changed = false;
        const client = await config_1.default.connect();
        try {
            await client.query('BEGIN');
            const circleRes = await client.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1 FOR UPDATE', [circleId]);
            const circle = circleRes.rows[0];
            if (!circle || circle.terminated_at) {
                throw new AppError_1.AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
            }
            if (normalizedRoutinePatients && normalizedRoutinePatients.length > 0) {
                await this.assertPatientsInCircle(circleId, normalizedRoutinePatients, client);
            }
            const targetRes = await client.query(`SELECT m.id, m.user_id, m.role_in_circle, u.role as user_role
         FROM care_circle_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.id = $1 AND m.circle_id = $2
         FOR UPDATE`, [targetMemberId, circleId]);
            const targetMember = targetRes.rows[0];
            if (!targetMember) {
                throw new AppError_1.AppError('MEMBER_NOT_FOUND', 'Target member not found in this Care Circle', 404);
            }
            if (targetMember.role_in_circle === 'OWNER' || targetMember.user_id === circle.owner_id) {
                throw new AppError_1.AppError('OWNER_INTRINSIC_AUTHORITY', 'Circle Owner has intrinsic authority and does not receive permission rows', 400);
            }
            if (targetMember.user_role === 'PATIENT') {
                throw new AppError_1.AppError('PATIENT_PERMISSIONS_FORBIDDEN', 'Patients cannot receive delegated Circle administration permissions', 400);
            }
            notifyTargetUserId = targetMember.user_id;
            const isOwner = actorId === circle.owner_id;
            const existingRes = await client.query('SELECT permission_name, patient_id FROM circle_permissions WHERE member_id = $1', [targetMemberId]);
            const existing = new Set(existingRes.rows.map((row) => row.permission_name));
            const existingRoutineGlobal = existingRes.rows.some((row) => row.permission_name === 'Manage Routines' && !row.patient_id);
            const existingRoutinePatients = new Set(existingRes.rows
                .filter((row) => row.permission_name === 'Manage Routines' && Boolean(row.patient_id))
                .map((row) => row.patient_id));
            const requested = new Set(permissions);
            let actorRows = [];
            if (!isOwner) {
                if (targetMember.user_id === actorId) {
                    throw new AppError_1.AppError('SELF_GRANT_FORBIDDEN', 'A member cannot modify their own permissions', 403);
                }
                actorRows = await this.getActorPermissionRows(circleId, actorId, client);
                const actorPerms = new Set(actorRows.map((row) => row.permission_name));
                if (!actorPerms.has('Manage Member Permissions')) {
                    throw new AppError_1.AppError('FORBIDDEN', 'Only the Circle Owner or a member with "Manage Member Permissions" can modify permissions', 403);
                }
                // `Manage Member Permissions` is Owner-controlled. Delegates may submit the current
                // state but cannot grant or revoke it; any existing row is preserved.
                if (requested.has('Manage Member Permissions') && !existing.has('Manage Member Permissions')) {
                    throw new AppError_1.AppError('OWNER_ONLY_PERMISSION', 'Only the Circle Owner can grant "Manage Member Permissions"', 403);
                }
                requested.delete('Manage Member Permissions');
                if (existing.has('Manage Member Permissions')) {
                    requested.add('Manage Member Permissions');
                }
                for (const perm of requested) {
                    if (!existing.has(perm) && !actorPerms.has(perm)) {
                        throw new AppError_1.AppError('CANNOT_GRANT_UNHELD_PERMISSION', `Cannot grant "${perm}" because you do not hold this permission yourself`, 403);
                    }
                }
                for (const perm of existing) {
                    if (perm === 'Manage Member Permissions')
                        continue;
                    if (!requested.has(perm) && !actorPerms.has(perm)) {
                        throw new AppError_1.AppError('CANNOT_REVOKE_UNHELD_PERMISSION', `Cannot revoke "${perm}" because you do not hold this permission yourself`, 403);
                    }
                }
            }
            const toAdd = [...requested].filter((perm) => !existing.has(perm));
            const toRemove = [...existing].filter((perm) => !requested.has(perm));
            const isCaregiverTarget = targetMember.role_in_circle === 'CAREGIVER' || targetMember.user_role === 'CAREGIVER';
            const syncRoutineScope = requested.has('Manage Routines') && normalizedRoutinePatients !== null;
            if (!isOwner && (toAdd.includes('Manage Routines') || toRemove.includes('Manage Routines') || syncRoutineScope)) {
                const nextRoutineGlobal = requested.has('Manage Routines') && normalizedRoutinePatients === null
                    ? existingRoutineGlobal || toAdd.includes('Manage Routines')
                    : false;
                const nextRoutinePatients = !requested.has('Manage Routines')
                    ? new Set()
                    : syncRoutineScope
                        ? new Set(normalizedRoutinePatients)
                        : existingRoutinePatients;
                const changedPatients = new Set();
                for (const pid of nextRoutinePatients) {
                    if (!existingRoutinePatients.has(pid))
                        changedPatients.add(pid);
                }
                for (const pid of existingRoutinePatients) {
                    if (!nextRoutinePatients.has(pid))
                        changedPatients.add(pid);
                }
                const touchesGlobalGrant = existingRoutineGlobal !== nextRoutineGlobal;
                this.assertActorRoutineScope(actorRows, [...changedPatients], touchesGlobalGrant, 'CANNOT_MODIFY_OUTSIDE_PATIENT_SCOPE', 'Cannot grant or revoke "Manage Routines" outside your authorized patient scope');
            }
            if (isCaregiverTarget && requested.has('Manage Routines')) {
                if (normalizedRoutinePatients !== null && normalizedRoutinePatients.length === 0) {
                    throw new AppError_1.AppError('PATIENT_SCOPE_REQUIRED', 'At least one patient must be selected when granting "Manage Routines" to a caregiver', 400);
                }
                if (normalizedRoutinePatients === null && toAdd.includes('Manage Routines')) {
                    throw new AppError_1.AppError('PATIENT_SCOPE_REQUIRED', 'Patient scope ("routinePatientIds") is required when granting "Manage Routines" to a caregiver', 400);
                }
                if (normalizedRoutinePatients !== null) {
                    await this.assertCaregiverAssignmentsInCircle(circleId, targetMember.user_id, normalizedRoutinePatients, client);
                }
            }
            if (toRemove.length > 0) {
                await client.query(`DELETE FROM circle_permissions
           WHERE member_id = $1 AND permission_name = ANY($2::text[])`, [targetMemberId, toRemove]);
            }
            if (syncRoutineScope) {
                await client.query(`DELETE FROM circle_permissions
           WHERE member_id = $1 AND permission_name = 'Manage Routines'`, [targetMemberId]);
                for (const pid of normalizedRoutinePatients) {
                    await client.query(`INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by)
             VALUES ($1, 'Manage Routines', $2, $3)
             ON CONFLICT (member_id, permission_name, patient_id) WHERE patient_id IS NOT NULL
             DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = NOW()`, [targetMemberId, pid, actorId]);
                }
            }
            for (const perm of toAdd) {
                if (perm === 'Manage Routines' && syncRoutineScope) {
                    continue;
                }
                await client.query(`INSERT INTO circle_permissions (member_id, permission_name, patient_id, granted_by)
           VALUES ($1, $2, NULL, $3)
           ON CONFLICT (member_id, permission_name) WHERE patient_id IS NULL
           DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = NOW()`, [targetMemberId, perm, actorId]);
            }
            await client.query('COMMIT');
            changed = toAdd.length > 0 || toRemove.length > 0 || syncRoutineScope;
        }
        catch (err) {
            await client.query('ROLLBACK');
            throw err;
        }
        finally {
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
    async notifyPermissionsChanged(circleId, memberId, userId) {
        try {
            const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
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
        }
        catch (_) {
            // Socket delivery is best-effort; persistence is authoritative.
        }
    }
    /**
     * Get all permissions held by a specific member.
     */
    async getMemberPermissions(memberId) {
        const res = await config_1.default.query(`SELECT id, member_id, permission_name, patient_id, granted_by, granted_at
       FROM circle_permissions
       WHERE member_id = $1
       ORDER BY granted_at ASC`, [memberId]);
        return res.rows;
    }
}
exports.PermissionsService = PermissionsService;
exports.permissionsService = new PermissionsService();
//# sourceMappingURL=permissions.service.js.map