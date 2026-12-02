/**
 * Patients actively assigned to the authenticated Professional Caregiver.
 */
export declare function getMyPatients(caregiverId: string): Promise<any[]>;
/**
 * Caregivers actively assigned to a Patient.
 */
export declare function getMyCaregivers(patientId: string): Promise<any[]>;
/**
 * Caller-authorized caregiver connections across all active Care Circles the Family user
 * belongs to. Explicitly separates relationship membership from patient assignments.
 */
export declare function getMyCircleCaregivers(familyUserId: string): Promise<any[]>;
/**
 * Members of the Patient's active Care Circle. When `requestedPatientId` is supplied,
 * returns members of the Circle coordinating that specific patient (after caller check).
 */
export declare function getMyFamily(userId: string, role: string, requestedPatientId?: string): Promise<any[]>;
/**
 * Caregiver discovery search. Delegates to the canonical discovery service;
 * phone/email are never exposed.
 */
export declare function searchCaregivers(patientId: string, query: string): Promise<{
    id: string;
    name: string;
    photo_url: string | null;
    city: string | null;
    bio: string | null;
    years_of_experience: number;
    specializations: string[];
    languages_spoken: string[];
    availability_types: string[];
    service_radius_km: number;
    hourly_rate_inr: number | null;
    daily_rate_inr: number | null;
    rating: number | null;
    rating_count: number;
    professional_role: string | null;
}[]>;
//# sourceMappingURL=relationships.service.d.ts.map