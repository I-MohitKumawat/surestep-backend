import type { User } from '../../shared/types';
import type { CaregiverDetailedProfile, DiscoveryQueryParams, DiscoverySearchResponse, ServiceDiscoveryResponse } from './discovery.types';
export interface CareCircleAuthEvaluation {
    hasActiveRelationship: boolean;
    relationshipType: string | null;
    relationshipStatus: string | null;
    hasCareResponsibility: boolean;
    canDiscoverCaregivers: boolean;
    patientCity: string | null;
}
export declare function evaluateFamilyCareDiscoveryAuth(familyUserId: string, targetPatientId: string): Promise<CareCircleAuthEvaluation>;
export declare function validateDiscoveryAccess(user: User, targetPatientId?: string): Promise<{
    targetPatientCity?: string | null;
}>;
export declare function searchServices(inputParams: Partial<DiscoveryQueryParams>, user: User): Promise<ServiceDiscoveryResponse>;
export declare function searchCaregivers(inputParams: Partial<DiscoveryQueryParams>, user: User): Promise<DiscoverySearchResponse>;
export declare function getCaregiverProfileById(caregiverId: string, user: User, targetPatientId?: string): Promise<CaregiverDetailedProfile>;
//# sourceMappingURL=discovery.service.d.ts.map