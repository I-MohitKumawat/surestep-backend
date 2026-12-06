import type { User } from '../../shared/types';
import { type AssistedRecruitmentStatusDTO, type CareRequirementOwnerDTO, type OpportunityPublicDTO } from './marketplace.types';
/**
 * Shared live SQL predicate ensuring an opportunity is:
 *  - OPEN with explicit public_visibility_consent = TRUE
 *  - Clean under publication review
 *  - Linked to an active, non-deleted PATIENT and active poster
 *  - Still backed by valid authority (self can_find_caregivers=TRUE OR active non-terminated Circle with Owner/Search permission)
 */
export declare const ACTIVE_PUBLIC_REQUIREMENT_SQL = "\n  req.status = 'OPEN'\n  AND req.public_visibility_consent = TRUE\n  AND req.publication_review_status IN ('PENDING_AUTO_CHECK', 'APPROVED')\n  AND pat.role = 'PATIENT'\n  AND pat.is_active = TRUE\n  AND pat.deleted_at IS NULL\n  AND poster.is_active = TRUE\n  AND poster.deleted_at IS NULL\n  AND (\n    (\n      req.posted_by = req.patient_id\n      AND COALESCE(pp.can_find_caregivers, pp.onboarding_source <> 'FAMILY', FALSE) = TRUE\n      AND (\n        req.circle_id IS NULL\n        OR EXISTS (\n          SELECT 1\n          FROM patient_circle_associations pca_self\n          JOIN care_circles cc_self ON cc_self.id = pca_self.circle_id AND cc_self.terminated_at IS NULL\n          WHERE pca_self.circle_id = req.circle_id\n            AND pca_self.patient_id = req.patient_id\n        )\n      )\n    )\n    OR (\n      req.posted_by <> req.patient_id\n      AND req.circle_id IS NOT NULL\n      AND EXISTS (\n        SELECT 1\n        FROM patient_circle_associations pca_fam\n        JOIN care_circles cc_fam ON cc_fam.id = pca_fam.circle_id AND cc_fam.terminated_at IS NULL\n        WHERE pca_fam.circle_id = req.circle_id\n          AND pca_fam.patient_id = req.patient_id\n          AND (\n            cc_fam.owner_id = req.posted_by\n            OR EXISTS (\n              SELECT 1\n              FROM care_circle_members ccm_fam\n              JOIN circle_permissions cp_fam ON cp_fam.member_id = ccm_fam.id\n              WHERE ccm_fam.circle_id = cc_fam.id\n                AND ccm_fam.user_id = req.posted_by\n                AND cp_fam.permission_name = 'Search/Request Caregivers'\n            )\n          )\n      )\n    )\n  )\n";
export declare function getRequirementMissingPublishFields(row: any): string[];
export declare function mapCareRequirementOwnerDTO(row: any): CareRequirementOwnerDTO;
export declare function mapOpportunityPublicDTO(row: any): OpportunityPublicDTO;
export declare function createCareRequirement(user: User, rawBody: unknown): Promise<CareRequirementOwnerDTO>;
export declare function listMyCareRequirements(user: User, rawQuery: unknown): Promise<AssistedRecruitmentStatusDTO | {
    mode: 'MANAGED';
    requirements: CareRequirementOwnerDTO[];
}>;
export declare function getMyCareRequirementById(user: User, requirementId: string): Promise<CareRequirementOwnerDTO>;
export declare function updateCareRequirement(user: User, requirementId: string, rawBody: unknown): Promise<CareRequirementOwnerDTO>;
export declare function publishCareRequirement(user: User, requirementId: string, rawBody: unknown): Promise<CareRequirementOwnerDTO>;
export declare function pauseCareRequirement(user: User, requirementId: string): Promise<CareRequirementOwnerDTO>;
export declare function closeCareRequirement(user: User, requirementId: string, rawBody: unknown): Promise<CareRequirementOwnerDTO>;
export declare function searchOpportunities(user: User, rawQuery: unknown): Promise<{
    opportunities: OpportunityPublicDTO[];
    pagination: {
        total: any;
        page: number;
        limit: number;
        totalPages: number;
        hasMore: boolean;
    };
}>;
export declare function getOpportunityById(user: User, requirementId: string): Promise<OpportunityPublicDTO>;
export declare function listSavedOpportunities(user: User, rawQuery?: unknown): Promise<{
    opportunities: OpportunityPublicDTO[];
    pagination: {
        total: any;
        page: number;
        limit: number;
        totalPages: number;
        hasMore: boolean;
    };
}>;
export declare function saveOpportunity(user: User, requirementId: string): Promise<{
    saved: true;
    requirementId: string;
}>;
export declare function removeSavedOpportunity(user: User, requirementId: string): Promise<{
    saved: false;
    requirementId: string;
}>;
export declare function createMarketplaceReport(user: User, rawBody: unknown): Promise<{
    report: {
        id: any;
        targetType: any;
        targetId: any;
        reasonCode: any;
        status: any;
        createdAt: string;
    };
    escalatedToReview: boolean;
}>;
//# sourceMappingURL=requirementsAndOpportunities.service.d.ts.map