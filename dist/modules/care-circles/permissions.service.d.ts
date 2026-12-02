/**
 * SureStep — modules/care-circles/permissions.service.ts
 *
 * Canonical Delegated Permissions Service.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.2, 4.1, 4.2)
 *   - docs/workflows/03-CARE-CIRCLE.md (Sections 9, 10)
 */
import { CanonicalPermissionName } from './care-circles.types';
export declare class PermissionsService {
    private assertPatientsInCircle;
    private assertCaregiverAssignmentsInCircle;
    private getActorPermissionRows;
    private assertActorRoutineScope;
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
    grantPermission(circleId: string, actorId: string, targetMemberId: string, permissionName: CanonicalPermissionName, patientId?: string | null): Promise<any>;
    /**
     * Revoke a canonical delegated permission.
     * Invariants (03-CARE-CIRCLE.md §10):
     *   - Only Circle Owner can revoke 'Manage Member Permissions'.
     *   - Circle Owner or member with 'Manage Member Permissions' can revoke other permissions
     *     they hold themselves.
     *   - A delegate cannot modify their own permissions.
     *   - Revocation takes effect immediately.
     */
    revokePermission(circleId: string, actorId: string, targetMemberId: string, permissionName: CanonicalPermissionName, patientId?: string | null): Promise<{
        success: boolean;
        revoked: boolean;
    }>;
    /**
     * Check if a user holds a specific canonical permission in a Care Circle.
     * Owner has intrinsic authority for all 4 canonical operations.
     */
    hasPermission(circleId: string, userId: string, permissionName: CanonicalPermissionName, patientId?: string | null): Promise<boolean>;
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
    setMemberPermissions(circleId: string, actorId: string, targetMemberId: string, permissions: CanonicalPermissionName[], routinePatientIds?: string[] | null): Promise<any[]>;
    /**
     * Broadcast a permission change so clients refresh authorization state immediately.
     */
    private notifyPermissionsChanged;
    /**
     * Get all permissions held by a specific member.
     */
    getMemberPermissions(memberId: string): Promise<any[]>;
}
export declare const permissionsService: PermissionsService;
//# sourceMappingURL=permissions.service.d.ts.map