"use strict";
/**
 * SureStep — modules/care-circles/invitations.service.ts
 *
 * 6-Digit Numeric Invitation & Join Request Engine.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.2, 5.4)
 *   - docs/workflows/03-CARE-CIRCLE.md (Sections 2, 3, 4, 5, 6, 7)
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
exports.invitationsService = exports.InvitationsService = void 0;
const crypto_1 = __importDefault(require("crypto"));
const config_1 = __importDefault(require("../../db/config"));
const AppError_1 = require("../../shared/errors/AppError");
const socketRooms_1 = require("../../shared/realtime/socketRooms");
function resolveJoinCapabilityChoices(applicantRole, capabilities) {
    if (applicantRole !== 'PATIENT') {
        return { manageOwnRoutines: null, findCaregivers: null };
    }
    const manage = capabilities?.manageOwnRoutines ?? capabilities?.can_manage_own_routines;
    const find = capabilities?.findCaregivers ?? capabilities?.can_find_caregivers;
    if (typeof manage !== 'boolean' || typeof find !== 'boolean') {
        throw new AppError_1.AppError('CAPABILITY_CHOICES_REQUIRED', 'Patients must explicitly choose both routine management and caregiver discovery preferences before joining a Care Circle', 400);
    }
    return { manageOwnRoutines: manage, findCaregivers: find };
}
class InvitationsService {
    /**
     * Generates a 6-digit numeric invitation code with a 72-hour TTL.
     * Actor must be Circle Owner or hold 'Manage Member Permissions'.
     * In accordance with 03-CARE-CIRCLE.md §2:
     *   "Regenerating an active invitation invalidates the previous invitation."
     */
    async generateInvitation(circleId, actorId) {
        // 1. Verify Circle is active
        const circleRes = await config_1.default.query('SELECT id, name, owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
        const circle = circleRes.rows[0];
        if (!circle || circle.terminated_at) {
            throw new AppError_1.AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
        }
        // 2. Authorize actor
        await this.assertCanManageMembers(circleId, actorId, circle.owner_id);
        // 3. Invalidate any existing ACTIVE invitation for this Circle
        await config_1.default.query(`UPDATE circle_invitations
       SET status = 'REVOKED'
       WHERE circle_id = $1 AND status = 'ACTIVE'`, [circleId]);
        // 4. Generate unique 6-digit numeric code
        let code = '';
        let isUnique = false;
        for (let attempts = 0; attempts < 10; attempts++) {
            // 6 digits: 100000 to 999999
            const num = crypto_1.default.randomInt(100000, 1000000);
            code = num.toString();
            const existing = await config_1.default.query('SELECT id FROM circle_invitations WHERE code = $1', [code]);
            if (existing.rows.length === 0) {
                isUnique = true;
                break;
            }
        }
        if (!isUnique) {
            throw new AppError_1.AppError('CODE_GENERATION_FAILED', 'Could not generate a unique invitation code', 500);
        }
        // 5. Insert new 72-hour invitation
        const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
        const insertRes = await config_1.default.query(`INSERT INTO circle_invitations (circle_id, code, created_by, status, expires_at)
       VALUES ($1, $2, $3, 'ACTIVE', $4)
       RETURNING *`, [circleId, code, actorId, expiresAt.toISOString()]);
        return this.mapInvitation(insertRes.rows[0]);
    }
    /**
     * Return the Circle's current ACTIVE invitation without regenerating it.
     * Regenerating is an explicit Owner/delegate action because it invalidates the previous code.
     */
    async getActiveInvitation(circleId, actorId) {
        const circleRes = await config_1.default.query('SELECT id, name, owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
        const circle = circleRes.rows[0];
        if (!circle || circle.terminated_at) {
            throw new AppError_1.AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
        }
        await this.assertCanManageMembers(circleId, actorId, circle.owner_id);
        const res = await config_1.default.query(`SELECT * FROM circle_invitations
       WHERE circle_id = $1 AND status = 'ACTIVE'
       ORDER BY created_at DESC
       LIMIT 1`, [circleId]);
        const inv = res.rows[0];
        if (!inv)
            return null;
        if (new Date(inv.expires_at) < new Date()) {
            await config_1.default.query(`UPDATE circle_invitations SET status = 'EXPIRED' WHERE id = $1`, [inv.id]);
            return null;
        }
        return this.mapInvitation(inv);
    }
    async revokeActiveInvitation(circleId, actorId) {
        const circleRes = await config_1.default.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
        const circle = circleRes.rows[0];
        if (!circle || circle.terminated_at) {
            throw new AppError_1.AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
        }
        await this.assertCanManageMembers(circleId, actorId, circle.owner_id);
        const res = await config_1.default.query(`UPDATE circle_invitations
       SET status = 'REVOKED'
       WHERE circle_id = $1 AND status = 'ACTIVE'
       RETURNING *`, [circleId]);
        return { success: true, revoked: res.rows.length, invitations: res.rows.map((row) => this.mapInvitation(row)) };
    }
    mapInvitation(inv) {
        if (!inv)
            return null;
        return {
            id: inv.id,
            code: inv.code,
            status: inv.status,
            circle_id: inv.circle_id,
            circleId: inv.circle_id,
            created_by: inv.created_by,
            expires_at: inv.expires_at,
            expiresAt: inv.expires_at,
            used_at: inv.used_at,
            created_at: inv.created_at,
        };
    }
    /**
     * Look up an invitation by 6-digit code.
     * Validates code and TTL.
     * Does NOT expose Patient care information prior to membership approval (03-CARE-CIRCLE.md §2).
     */
    async getInvitationByCode(code) {
        if (!/^[0-9]{6}$/.test(code)) {
            throw new AppError_1.AppError('INVALID_CODE_FORMAT', 'Invitation code must be strictly 6 numeric digits', 400);
        }
        const res = await config_1.default.query(`SELECT i.*, c.name as circle_name, u.name as owner_name, c.terminated_at
       FROM circle_invitations i
       JOIN care_circles c ON i.circle_id = c.id
       JOIN users u ON c.owner_id = u.id
       WHERE i.code = $1`, [code]);
        const inv = res.rows[0];
        if (!inv || inv.terminated_at) {
            throw new AppError_1.AppError('INVITATION_NOT_FOUND', 'Invitation not found or circle no longer active', 404);
        }
        if (inv.status !== 'ACTIVE') {
            throw new AppError_1.AppError('INVITATION_INACTIVE', `Invitation is ${inv.status.toLowerCase()} and cannot be used`, 400);
        }
        // Check expiry
        if (new Date(inv.expires_at) < new Date()) {
            await config_1.default.query(`UPDATE circle_invitations SET status = 'EXPIRED' WHERE id = $1`, [inv.id]);
            throw new AppError_1.AppError('INVITATION_EXPIRED', 'Invitation has expired', 400);
        }
        return {
            id: inv.id,
            circleId: inv.circle_id,
            circleName: inv.circle_name,
            ownerName: inv.owner_name,
            expiresAt: inv.expires_at,
            status: inv.status,
        };
    }
    /**
     * Submit a Join Request using a 6-digit invitation code.
     * Rules:
     *   - Transitions invitation to 'USED' immediately upon creating the join request (03-CARE-CIRCLE.md §2, §3).
     *   - Does not grant membership immediately; creates a PENDING join request.
     *   - Applicant must not already belong to an active Circle.
     *   - Duplicate pending requests rejected by idx_uq_pending_circle_join_request.
     */
    async submitJoinRequest(code, applicantUserId, capabilities) {
        // 1. Verify applicant
        const userRes = await config_1.default.query('SELECT id, role, is_active FROM users WHERE id = $1', [applicantUserId]);
        const user = userRes.rows[0];
        if (!user || !user.is_active) {
            throw new AppError_1.AppError('USER_NOT_FOUND', 'Active user not found', 404);
        }
        const { manageOwnRoutines, findCaregivers } = resolveJoinCapabilityChoices(user.role, capabilities);
        // 2. Validate invitation
        const invitation = await this.getInvitationByCode(code);
        // 3. Check single active Circle invariant (user cannot already belong to an active circle)
        const existingMembership = await config_1.default.query(`SELECT m.id FROM care_circle_members m
       JOIN care_circles c ON m.circle_id = c.id
       WHERE m.user_id = $1 AND c.terminated_at IS NULL
       UNION
       SELECT pca.id FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       WHERE pca.patient_id = $1 AND c.terminated_at IS NULL`, [applicantUserId]);
        if (existingMembership.rows.length > 0) {
            throw new AppError_1.AppError('ALREADY_IN_ACTIVE_CIRCLE', 'User already belongs to an active Care Circle. V1 permits participation in only one active Circle.', 409);
        }
        // 4. Check if already has a pending request for this circle
        const existingPending = await config_1.default.query(`SELECT id FROM circle_join_requests WHERE circle_id = $1 AND user_id = $2 AND status = 'PENDING'`, [invitation.circleId, applicantUserId]);
        if (existingPending.rows.length > 0) {
            throw new AppError_1.AppError('PENDING_REQUEST_EXISTS', 'You already have a pending join request for this Care Circle', 409);
        }
        // 5. In a transaction, mark invitation USED and create PENDING join request
        const client = await config_1.default.connect();
        try {
            await client.query('BEGIN');
            // Re-verify and mark USED atomically
            const updateInv = await client.query(`UPDATE circle_invitations
         SET status = 'USED', used_at = NOW()
         WHERE id = $1 AND status = 'ACTIVE'
         RETURNING id`, [invitation.id]);
            if (updateInv.rows.length === 0) {
                throw new AppError_1.AppError('INVITATION_UNAVAILABLE', 'Invitation is no longer active', 400);
            }
            const requestRes = await client.query(`INSERT INTO circle_join_requests (
           circle_id, user_id, invitation_id, status,
           requested_manage_own_routines, requested_find_caregivers
         )
         VALUES ($1, $2, $3, 'PENDING', $4, $5)
         RETURNING *`, [
                invitation.circleId,
                applicantUserId,
                invitation.id,
                manageOwnRoutines,
                findCaregivers,
            ]);
            await client.query('COMMIT');
            const joinRequest = requestRes.rows[0];
            await this.notifyJoinRequestCreated(invitation.circleId, applicantUserId, user.role);
            return joinRequest;
        }
        catch (err) {
            await client.query('ROLLBACK');
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * List pending join requests for a Care Circle.
     * Actor must be Circle Owner or hold 'Manage Member Permissions'.
     */
    async listPendingJoinRequests(circleId, actorId) {
        const circleRes = await config_1.default.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
        const circle = circleRes.rows[0];
        if (!circle || circle.terminated_at) {
            throw new AppError_1.AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
        }
        await this.assertCanManageMembers(circleId, actorId, circle.owner_id);
        const res = await config_1.default.query(`SELECT jr.id, jr.circle_id, jr.user_id, jr.invitation_id, jr.status, jr.created_at,
              jr.requested_manage_own_routines, jr.requested_find_caregivers,
              u.name, u.email, u.phone, u.role as applicant_role, u.photo_url
       FROM circle_join_requests jr
       JOIN users u ON jr.user_id = u.id
       WHERE jr.circle_id = $1 AND jr.status = 'PENDING'
       ORDER BY jr.created_at ASC`, [circleId]);
        return res.rows.map((row) => ({
            ...row,
            user_name: row.name,
            user_phone: row.phone,
            role_requested: row.applicant_role,
            role_in_circle: row.applicant_role,
        }));
    }
    async listMyPendingJoinRequests(userId) {
        const res = await config_1.default.query(`SELECT jr.id, jr.circle_id, jr.status, jr.created_at,
              jr.requested_manage_own_routines, jr.requested_find_caregivers,
              c.name AS circle_name, u.name AS owner_name
       FROM circle_join_requests jr
       JOIN care_circles c ON jr.circle_id = c.id
       JOIN users u ON c.owner_id = u.id
       WHERE jr.user_id = $1
         AND jr.status = 'PENDING'
         AND c.terminated_at IS NULL
       ORDER BY jr.created_at DESC`, [userId]);
        return res.rows;
    }
    /**
     * Review a pending join request (ACCEPTED or REJECTED).
     * Actor must be Circle Owner or hold 'Manage Member Permissions'.
     *
     * Acceptance creates Circle membership only (plus the Patient-Circle association for a
     * Patient applicant). It must not create caregiver relationships, Patient assignments,
     * or any other Patient-specific access (03-CARE-CIRCLE.md §4, §6, §7).
     *
     * When `expectedCircleId` is provided (the route Circle), a request from another Circle is
     * treated as not found so a delegate cannot review outside their Circle.
     */
    async reviewJoinRequest(requestId, reviewerId, dto, expectedCircleId) {
        const { decision } = dto;
        if (decision !== 'ACCEPTED' && decision !== 'REJECTED') {
            throw new AppError_1.AppError('INVALID_DECISION', 'Decision must be ACCEPTED or REJECTED', 400);
        }
        // 1. Fetch join request
        const reqRes = await config_1.default.query(`SELECT jr.*, c.owner_id, c.terminated_at, u.role as applicant_role
       FROM circle_join_requests jr
       JOIN care_circles c ON jr.circle_id = c.id
       JOIN users u ON jr.user_id = u.id
       WHERE jr.id = $1`, [requestId]);
        const joinReq = reqRes.rows[0];
        if (!joinReq ||
            joinReq.terminated_at ||
            (expectedCircleId !== undefined && joinReq.circle_id !== expectedCircleId)) {
            throw new AppError_1.AppError('REQUEST_NOT_FOUND', 'Join request not found or circle terminated', 404);
        }
        if (joinReq.status !== 'PENDING') {
            throw new AppError_1.AppError('REQUEST_ALREADY_REVIEWED', `Join request is already ${joinReq.status}`, 400);
        }
        // 2. Authorize reviewer
        await this.assertCanManageMembers(joinReq.circle_id, reviewerId, joinReq.owner_id);
        const client = await config_1.default.connect();
        try {
            await client.query('BEGIN');
            if (decision === 'REJECTED') {
                const rejectedRes = await client.query(`UPDATE circle_join_requests
           SET status = 'REJECTED', reviewed_by = $1, reviewed_at = NOW()
           WHERE id = $2 AND status = 'PENDING'
           RETURNING *`, [reviewerId, requestId]);
                if (rejectedRes.rowCount === 0) {
                    throw new AppError_1.AppError('REQUEST_ALREADY_REVIEWED', 'Join request is no longer pending', 400);
                }
                await client.query('COMMIT');
                await this.notifyJoinRequestReviewed(joinReq.user_id, joinReq.circle_id, 'REJECTED');
                return { request: rejectedRes.rows[0], membership: null, association: null };
            }
            const otherMembership = await client.query(`SELECT m.id FROM care_circle_members m
         JOIN care_circles c ON m.circle_id = c.id
         WHERE m.user_id = $1 AND c.terminated_at IS NULL AND m.circle_id <> $2
         UNION
         SELECT pca.id FROM patient_circle_associations pca
         JOIN care_circles c ON pca.circle_id = c.id
         WHERE pca.patient_id = $1 AND c.terminated_at IS NULL AND pca.circle_id <> $2`, [joinReq.user_id, joinReq.circle_id]);
            if (otherMembership.rows.length > 0) {
                throw new AppError_1.AppError('ALREADY_IN_ACTIVE_CIRCLE', 'Applicant already belongs to another active Care Circle and cannot be accepted into this one.', 409);
            }
            // Patient consent is captured by the pending request; acceptance atomically records the
            // association, membership, and patient-consented retained capabilities without
            // overwriting onboarding provenance or granting third-party care access.
            let association = null;
            let appliedCapabilities = null;
            if (joinReq.applicant_role === 'PATIENT') {
                const assocRes = await client.query(`INSERT INTO patient_circle_associations (circle_id, patient_id, associated_by)
           VALUES ($1, $2, $3)
           ON CONFLICT (circle_id, patient_id) DO UPDATE SET associated_by = EXCLUDED.associated_by
           RETURNING *`, [joinReq.circle_id, joinReq.user_id, reviewerId]);
                association = assocRes.rows[0];
                const profRes = await client.query(`SELECT onboarding_source, can_manage_own_routines, can_find_caregivers, location_sharing_enabled
           FROM patient_profiles
           WHERE user_id = $1
           FOR UPDATE`, [joinReq.user_id]);
                const existingProf = profRes.rows[0];
                const provenance = existingProf?.onboarding_source || 'SELF';
                const fallbackCap = provenance !== 'FAMILY';
                const nextManageRoutines = typeof joinReq.requested_manage_own_routines === 'boolean'
                    ? joinReq.requested_manage_own_routines
                    : (existingProf?.can_manage_own_routines ?? fallbackCap);
                const nextFindCaregivers = typeof joinReq.requested_find_caregivers === 'boolean'
                    ? joinReq.requested_find_caregivers
                    : (existingProf?.can_find_caregivers ?? fallbackCap);
                const nextLocationSharing = existingProf?.location_sharing_enabled ?? true;
                await client.query(`INSERT INTO patient_profiles (
             user_id, onboarding_source, care_mode,
             can_manage_own_routines, can_find_caregivers, location_sharing_enabled
           )
           VALUES ($1, $2, 'ASSISTED', $3, $4, $5)
           ON CONFLICT (user_id) DO UPDATE SET
             care_mode = 'ASSISTED',
             can_manage_own_routines = EXCLUDED.can_manage_own_routines,
             can_find_caregivers = EXCLUDED.can_find_caregivers,
             updated_at = NOW()`, [
                    joinReq.user_id,
                    provenance,
                    nextManageRoutines,
                    nextFindCaregivers,
                    nextLocationSharing,
                ]);
                await client.query(`INSERT INTO patient_capability_audit_logs (
             patient_id, changed_by, source, circle_id,
             care_mode, can_manage_own_routines, can_find_caregivers, location_sharing_enabled
           )
           VALUES ($1, $2, 'CIRCLE_JOIN_APPROVAL', $3, 'ASSISTED', $4, $5, $6)`, [
                    joinReq.user_id,
                    joinReq.user_id,
                    joinReq.circle_id,
                    nextManageRoutines,
                    nextFindCaregivers,
                    nextLocationSharing,
                ]);
                appliedCapabilities = {
                    careMode: 'ASSISTED',
                    canManageOwnRoutines: nextManageRoutines,
                    canFindCaregivers: nextFindCaregivers,
                    locationSharingEnabled: nextLocationSharing,
                };
            }
            const acceptedRes = await client.query(`UPDATE circle_join_requests
         SET status = 'ACCEPTED', reviewed_by = $1, reviewed_at = NOW()
         WHERE id = $2 AND status = 'PENDING'
         RETURNING *`, [reviewerId, requestId]);
            if (acceptedRes.rowCount === 0) {
                throw new AppError_1.AppError('REQUEST_ALREADY_REVIEWED', 'Join request is no longer pending', 400);
            }
            // Circle membership only. Caregiver relationships and Patient assignments are
            // separate workflows and must never be created by join acceptance.
            const roleInCircle = joinReq.applicant_role === 'CAREGIVER'
                ? 'CAREGIVER'
                : 'MEMBER';
            await client.query(`INSERT INTO care_circle_members (circle_id, user_id, role_in_circle)
         VALUES ($1, $2, $3)
         ON CONFLICT (circle_id, user_id) DO UPDATE SET role_in_circle = EXCLUDED.role_in_circle`, [joinReq.circle_id, joinReq.user_id, roleInCircle]);
            const memRes = await client.query(`SELECT * FROM care_circle_members WHERE circle_id = $1 AND user_id = $2`, [joinReq.circle_id, joinReq.user_id]);
            await client.query('COMMIT');
            // Membership changes take effect on already-open sockets.
            await (0, socketRooms_1.syncUserSocketRooms)(joinReq.user_id);
            if (appliedCapabilities) {
                try {
                    const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
                    io.to(`user:${joinReq.user_id}`).emit('patient:capabilities_updated', appliedCapabilities);
                }
                catch (_) { }
            }
            await this.notifyJoinRequestReviewed(joinReq.user_id, joinReq.circle_id, 'ACCEPTED');
            return {
                request: acceptedRes.rows[0],
                membership: memRes.rows[0],
                association,
                capabilities: appliedCapabilities,
            };
        }
        catch (err) {
            await client.query('ROLLBACK');
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper: Assert actor is Circle Owner OR holds 'Manage Member Permissions'.
     */
    async assertCanManageMembers(circleId, actorId, ownerId) {
        if (actorId === ownerId) {
            return; // Intrinsic Owner authority
        }
        const permRes = await config_1.default.query(`SELECT p.id FROM circle_permissions p
       JOIN care_circle_members m ON p.member_id = m.id
       WHERE m.circle_id = $1 AND m.user_id = $2 AND p.permission_name = 'Manage Member Permissions'`, [circleId, actorId]);
        if (permRes.rows.length === 0) {
            throw new AppError_1.AppError('FORBIDDEN', 'Only the Circle Owner or a member with "Manage Member Permissions" can perform this action', 403);
        }
    }
    async notifyJoinRequestCreated(circleId, applicantUserId, applicantRole) {
        try {
            const [{ createInAppNotification }, circleRes, applicantRes, reviewerRes] = await Promise.all([
                Promise.resolve().then(() => __importStar(require('../notifications/notification.service'))),
                config_1.default.query('SELECT id, name, owner_id FROM care_circles WHERE id = $1', [circleId]),
                config_1.default.query('SELECT name FROM users WHERE id = $1', [applicantUserId]),
                config_1.default.query(`SELECT DISTINCT u.id
           FROM users u
           JOIN care_circles c ON c.owner_id = u.id
           WHERE c.id = $1
           UNION
           SELECT m.user_id AS id
           FROM care_circle_members m
           JOIN circle_permissions p ON p.member_id = m.id
           WHERE m.circle_id = $1 AND p.permission_name = 'Manage Member Permissions'`, [circleId]),
            ]);
            const circle = circleRes.rows[0];
            const applicantName = applicantRes.rows[0]?.name || 'A SureStep user';
            const roleLabel = (applicantRole || 'MEMBER').toLowerCase();
            for (const reviewer of reviewerRes.rows) {
                await createInAppNotification({
                    userId: reviewer.id,
                    title: 'Care Circle join request',
                    body: `${applicantName} requested to join ${circle?.name || 'your Care Circle'} as a ${roleLabel}.`,
                    notificationType: 'GENERAL',
                    payload: { route: 'CareCircleManageScreen', params: { circleId } },
                });
            }
            try {
                const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
                io.to(`circle:${circleId}`).emit('circle:join_request', {
                    circleId,
                    applicantUserId,
                    applicantRole,
                    createdAt: new Date().toISOString(),
                });
            }
            catch (_) { }
        }
        catch (err) {
            console.error('[invitations] Failed to notify join request:', err);
        }
    }
    async notifyJoinRequestReviewed(applicantUserId, circleId, decision) {
        try {
            const { createInAppNotification } = await Promise.resolve().then(() => __importStar(require('../notifications/notification.service')));
            const circleRes = await config_1.default.query('SELECT name FROM care_circles WHERE id = $1', [circleId]);
            const circleName = circleRes.rows[0]?.name || 'the Care Circle';
            await createInAppNotification({
                userId: applicantUserId,
                title: decision === 'ACCEPTED' ? 'Join request accepted' : 'Join request declined',
                body: decision === 'ACCEPTED'
                    ? `You are now a member of ${circleName}.`
                    : `Your request to join ${circleName} was declined.`,
                notificationType: 'GENERAL',
                payload: { circleId, decision },
            });
            try {
                const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
                io.to(`user:${applicantUserId}`).emit('circle:join_reviewed', {
                    circleId,
                    decision,
                    reviewedAt: new Date().toISOString(),
                });
                io.to(`circle:${circleId}`).emit('circle:membership_changed', {
                    circleId,
                    userId: applicantUserId,
                    decision,
                });
            }
            catch (_) { }
        }
        catch (err) {
            console.error('[invitations] Failed to notify join review:', err);
        }
    }
}
exports.InvitationsService = InvitationsService;
exports.invitationsService = new InvitationsService();
//# sourceMappingURL=invitations.service.js.map