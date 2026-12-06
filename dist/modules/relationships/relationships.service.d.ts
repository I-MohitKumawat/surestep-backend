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
 * Caregiver discovery search legacy alias. Delegates strictly to canonical discovery
 * service (enforcing publication consent, published service presence, and allowlist DTO).
 */
export declare function searchCaregivers(requesterId: string, query: string, targetPatientId?: string): Promise<{
    id: string;
    name: string;
    photo_url: string | null;
    headline: string | null;
    city: string | null;
    bio: string | null;
    years_of_experience: number;
    specializations: string[];
    languages_spoken: string[];
    availability_types: string[];
    transportation_mode: "OWN_VEHICLE" | "PUBLIC_TRANSPORT" | "NONE" | null;
    availability_status: "AVAILABLE" | "LIMITED" | "PAUSED" | null;
    schedule_timezone: string;
    service_radius_km: number;
    hourly_rate_inr: number | null;
    daily_rate_inr: number | null;
    professional_role: string | null;
    qualification_source: "SELF_REPORTED";
    services: import("../marketplace/marketplace.types").CaregiverServicePublicDTO[];
}[]>;
//# sourceMappingURL=relationships.service.d.ts.map