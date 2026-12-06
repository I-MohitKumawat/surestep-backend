import { z } from 'zod';
import { type CanonicalCapability, type CanonicalShift, type CareRequestRateType, type CareRequestScheduleType } from '../../shared/constants/care.constants';
import { type AvailabilityStatus, type CanonicalProfessionalRole, type SupportNeed, type TransportationMode } from '../../shared/constants/careTaxonomy';
export declare function normalizeCanonicalList(raw: unknown, aliases: Record<string, string>, validSet: Set<string>, fieldName: string): string[];
export declare function normalizeLanguageList(raw: unknown): string[];
export declare const CaregiverServiceInputSchema: z.ZodObject<{
    title: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    serviceRole: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    summary: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    capabilities: z.ZodOptional<z.ZodArray<z.ZodString>>;
    specializations: z.ZodOptional<z.ZodArray<z.ZodString>>;
    scheduleTypes: z.ZodOptional<z.ZodArray<z.ZodEnum<{
        RECURRING: "RECURRING";
        DATE_RANGE: "DATE_RANGE";
        FLEXIBLE: "FLEXIBLE";
        ONE_TIME: "ONE_TIME";
    }>>>;
    supportedShifts: z.ZodOptional<z.ZodArray<z.ZodString>>;
    rateType: z.ZodOptional<z.ZodNullable<z.ZodEnum<{
        HOURLY: "HOURLY";
        DAILY: "DAILY";
    }>>>;
    rateAmountInr: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    secondaryRateType: z.ZodOptional<z.ZodNullable<z.ZodEnum<{
        HOURLY: "HOURLY";
        DAILY: "DAILY";
    }>>>;
    secondaryRateAmountInr: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    serviceCity: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    serviceRadiusKm: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    isPublished: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
export declare const CaregiverServiceCreateSchema: z.ZodObject<{
    title: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    serviceRole: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    summary: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    capabilities: z.ZodOptional<z.ZodArray<z.ZodString>>;
    specializations: z.ZodOptional<z.ZodArray<z.ZodString>>;
    scheduleTypes: z.ZodOptional<z.ZodArray<z.ZodEnum<{
        RECURRING: "RECURRING";
        DATE_RANGE: "DATE_RANGE";
        FLEXIBLE: "FLEXIBLE";
        ONE_TIME: "ONE_TIME";
    }>>>;
    supportedShifts: z.ZodOptional<z.ZodArray<z.ZodString>>;
    rateType: z.ZodOptional<z.ZodNullable<z.ZodEnum<{
        HOURLY: "HOURLY";
        DAILY: "DAILY";
    }>>>;
    rateAmountInr: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    secondaryRateType: z.ZodOptional<z.ZodNullable<z.ZodEnum<{
        HOURLY: "HOURLY";
        DAILY: "DAILY";
    }>>>;
    secondaryRateAmountInr: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    serviceCity: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    serviceRadiusKm: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    isPublished: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
export declare const CaregiverServiceUpdateSchema: z.ZodObject<{
    title: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    serviceRole: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    summary: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    capabilities: z.ZodOptional<z.ZodArray<z.ZodString>>;
    specializations: z.ZodOptional<z.ZodArray<z.ZodString>>;
    scheduleTypes: z.ZodOptional<z.ZodArray<z.ZodEnum<{
        RECURRING: "RECURRING";
        DATE_RANGE: "DATE_RANGE";
        FLEXIBLE: "FLEXIBLE";
        ONE_TIME: "ONE_TIME";
    }>>>;
    supportedShifts: z.ZodOptional<z.ZodArray<z.ZodString>>;
    rateType: z.ZodOptional<z.ZodNullable<z.ZodEnum<{
        HOURLY: "HOURLY";
        DAILY: "DAILY";
    }>>>;
    rateAmountInr: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    secondaryRateType: z.ZodOptional<z.ZodNullable<z.ZodEnum<{
        HOURLY: "HOURLY";
        DAILY: "DAILY";
    }>>>;
    secondaryRateAmountInr: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    serviceCity: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    serviceRadiusKm: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    isPublished: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
export declare const CaregiverServicePublishSchema: z.ZodObject<{
    isPublished: z.ZodBoolean;
}, z.core.$strict>;
export type CaregiverServiceCreateInput = z.infer<typeof CaregiverServiceCreateSchema>;
export type CaregiverServiceUpdateInput = z.infer<typeof CaregiverServiceUpdateSchema>;
export interface CaregiverServiceDTO {
    id: string;
    caregiverId: string;
    title: string | null;
    serviceRole: CanonicalProfessionalRole | string | null;
    summary: string | null;
    capabilities: CanonicalCapability[];
    specializations: string[];
    scheduleTypes: CareRequestScheduleType[];
    supportedShifts: CanonicalShift[];
    rateType: CareRequestRateType | null;
    rateAmountInr: number | null;
    secondaryRateType: CareRequestRateType | null;
    secondaryRateAmountInr: number | null;
    hourlyRateInr: number | null;
    dailyRateInr: number | null;
    serviceCity: string | null;
    serviceRadiusKm: number | null;
    isPublished: boolean;
    publishedAt: string | null;
    publicationReviewStatus: string;
    archivedAt: string | null;
    isReadyToPublish: boolean;
    missingPublishFields: string[];
    createdAt: string;
    updatedAt: string;
}
export interface CaregiverServicePublicDTO {
    serviceId: string;
    caregiverId: string;
    title: string;
    serviceRole: string;
    summary: string;
    capabilities: CanonicalCapability[];
    specializations: string[];
    scheduleTypes: CareRequestScheduleType[];
    supportedShifts: CanonicalShift[];
    rateType: CareRequestRateType;
    rateAmountInr: number;
    secondaryRateType: CareRequestRateType | null;
    secondaryRateAmountInr: number | null;
    hourlyRateInr: number | null;
    dailyRateInr: number | null;
    serviceCity: string;
    serviceRadiusKm: number;
    publishedAt: string | null;
}
export declare const AvailabilitySlotInputSchema: z.ZodObject<{
    dayOfWeek: z.ZodNumber;
    shiftCode: z.ZodEnum<{
        DAY_SHIFT: "DAY_SHIFT";
        EVENING_SHIFT: "EVENING_SHIFT";
        OVERNIGHT: "OVERNIGHT";
        LIVE_IN: "LIVE_IN";
        WEEKEND: "WEEKEND";
        FULL_TIME: "FULL_TIME";
        PART_TIME: "PART_TIME";
        RESPITE: "RESPITE";
        ON_CALL: "ON_CALL";
    }>;
    startTimeLocal: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    endTimeLocal: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    spansMidnight: z.ZodOptional<z.ZodBoolean>;
    isActive: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
export declare const PutAvailabilitySchema: z.ZodObject<{
    availabilityStatus: z.ZodOptional<z.ZodNullable<z.ZodEnum<{
        AVAILABLE: "AVAILABLE";
        LIMITED: "LIMITED";
        PAUSED: "PAUSED";
    }>>>;
    scheduleTimezone: z.ZodOptional<z.ZodString>;
    slots: z.ZodArray<z.ZodObject<{
        dayOfWeek: z.ZodNumber;
        shiftCode: z.ZodEnum<{
            DAY_SHIFT: "DAY_SHIFT";
            EVENING_SHIFT: "EVENING_SHIFT";
            OVERNIGHT: "OVERNIGHT";
            LIVE_IN: "LIVE_IN";
            WEEKEND: "WEEKEND";
            FULL_TIME: "FULL_TIME";
            PART_TIME: "PART_TIME";
            RESPITE: "RESPITE";
            ON_CALL: "ON_CALL";
        }>;
        startTimeLocal: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        endTimeLocal: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        spansMidnight: z.ZodOptional<z.ZodBoolean>;
        isActive: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export interface AvailabilitySlotDTO {
    id: string;
    dayOfWeek: number;
    shiftCode: CanonicalShift;
    startTimeLocal: string | null;
    endTimeLocal: string | null;
    spansMidnight: boolean;
    timezone: string;
    isActive: boolean;
}
export interface CaregiverAvailabilityDTO {
    availabilityStatus: AvailabilityStatus | null;
    scheduleTimezone: string;
    isBookingSchedule: false;
    slots: AvailabilitySlotDTO[];
}
export declare const CareRequirementBaseSchema: z.ZodObject<{
    patientId: z.ZodOptional<z.ZodString>;
    title: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    careSummary: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    city: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    generalArea: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    preferredRole: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    dementiaExperienceRequired: z.ZodOptional<z.ZodBoolean>;
    supportNeeds: z.ZodOptional<z.ZodArray<z.ZodString>>;
    scheduleType: z.ZodOptional<z.ZodNullable<z.ZodEnum<{
        RECURRING: "RECURRING";
        DATE_RANGE: "DATE_RANGE";
        FLEXIBLE: "FLEXIBLE";
        ONE_TIME: "ONE_TIME";
    }>>>;
    requestedShifts: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
    daysOfWeek: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodNumber>>>;
    startDate: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    endDate: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    scheduleTimezone: z.ZodOptional<z.ZodString>;
    requiredCapabilities: z.ZodOptional<z.ZodArray<z.ZodString>>;
    preferredLanguages: z.ZodOptional<z.ZodArray<z.ZodString>>;
    budgetType: z.ZodOptional<z.ZodNullable<z.ZodEnum<{
        HOURLY: "HOURLY";
        DAILY: "DAILY";
    }>>>;
    budgetMinInr: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    budgetMaxInr: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    status: z.ZodOptional<z.ZodEnum<{
        DRAFT: "DRAFT";
        OPEN: "OPEN";
        PAUSED: "PAUSED";
    }>>;
    publicVisibilityConsent: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
export declare const CareRequirementPublishSchema: z.ZodObject<{
    publicVisibilityConsent: z.ZodLiteral<true>;
}, z.core.$strict>;
export declare const CareRequirementCloseSchema: z.ZodObject<{
    status: z.ZodDefault<z.ZodEnum<{
        CLOSED: "CLOSED";
        FILLED: "FILLED";
    }>>;
    closedReason: z.ZodOptional<z.ZodEnum<{
        OTHER: "OTHER";
        HIRED_MATCH: "HIRED_MATCH";
        NO_LONGER_NEEDED: "NO_LONGER_NEEDED";
        PAUSED_TEMPORARILY: "PAUSED_TEMPORARILY";
    }>>;
}, z.core.$strict>;
export declare const MyRequirementsQuerySchema: z.ZodObject<{
    patientId: z.ZodOptional<z.ZodString>;
    status: z.ZodDefault<z.ZodOptional<z.ZodEnum<{
        DRAFT: "DRAFT";
        OPEN: "OPEN";
        PAUSED: "PAUSED";
        CLOSED: "CLOSED";
        FILLED: "FILLED";
        ALL: "ALL";
    }>>>;
}, z.core.$strip>;
export interface CareRequirementOwnerDTO {
    id: string;
    patientId: string;
    circleId: string | null;
    postedBy: string;
    title: string | null;
    careSummary: string | null;
    city: string | null;
    generalArea: string | null;
    preferredRole: string | null;
    dementiaExperienceRequired: boolean;
    supportNeeds: SupportNeed[];
    scheduleType: CareRequestScheduleType | null;
    requestedShifts: CanonicalShift[] | null;
    daysOfWeek: number[] | null;
    startDate: string | null;
    endDate: string | null;
    scheduleTimezone: string;
    requiredCapabilities: CanonicalCapability[];
    preferredLanguages: string[];
    budgetType: CareRequestRateType | null;
    budgetMinInr: number | null;
    budgetMaxInr: number | null;
    status: 'DRAFT' | 'OPEN' | 'PAUSED' | 'FILLED' | 'CLOSED';
    publicVisibilityConsent: boolean;
    consentGrantedAt: string | null;
    publicationReviewStatus: string;
    closedReason: string | null;
    closedAt: string | null;
    isReadyToPublish: boolean;
    missingPublishFields: string[];
    createdAt: string;
    updatedAt: string;
}
export interface AssistedRecruitmentStatusDTO {
    mode: 'ASSISTED_READ_ONLY';
    recruitmentStatus: {
        hasActiveSearch: boolean;
        openRequirementsCount: number;
        pausedRequirementsCount: number;
        statusLabel: string;
    };
    requirements: [];
}
/**
 * Strictly non-identifying Opportunity DTO exposed to verified CAREGIVER accounts.
 * NEVER includes patientId, circleId, postedBy, patientName, phone, email, exact address,
 * coordinates, private media, or clinical diagnosis.
 */
export interface OpportunityPublicDTO {
    requirementId: string;
    title: string;
    careSummary: string;
    city: string;
    generalArea: string | null;
    preferredRole: string | null;
    dementiaExperienceRequired: boolean;
    supportNeeds: SupportNeed[];
    scheduleType: CareRequestScheduleType;
    requestedShifts: CanonicalShift[] | null;
    daysOfWeek: number[] | null;
    startDate: string | null;
    endDate: string | null;
    scheduleTimezone: string;
    requiredCapabilities: CanonicalCapability[];
    preferredLanguages: string[];
    budgetType: CareRequestRateType;
    budgetMinInr: number | null;
    budgetMaxInr: number;
    status: 'OPEN';
    requesterDisplayLabel: 'Family Care Circle' | 'Care Seeker';
    isSaved: boolean;
    createdAt: string;
    updatedAt: string;
}
export declare const SavedOpportunitiesQuerySchema: z.ZodObject<{
    page: z.ZodDefault<z.ZodCoercedNumber<unknown>>;
    limit: z.ZodDefault<z.ZodCoercedNumber<unknown>>;
}, z.core.$strip>;
export declare const OpportunitySearchQuerySchema: z.ZodObject<{
    query: z.ZodOptional<z.ZodString>;
    search: z.ZodOptional<z.ZodString>;
    city: z.ZodOptional<z.ZodString>;
    preferredRole: z.ZodOptional<z.ZodString>;
    scheduleType: z.ZodOptional<z.ZodEnum<{
        RECURRING: "RECURRING";
        DATE_RANGE: "DATE_RANGE";
        FLEXIBLE: "FLEXIBLE";
        ONE_TIME: "ONE_TIME";
    }>>;
    capabilities: z.ZodOptional<z.ZodPipe<z.ZodUnion<readonly [z.ZodString, z.ZodArray<z.ZodString>]>, z.ZodTransform<string[], string | string[]>>>;
    supportNeeds: z.ZodOptional<z.ZodPipe<z.ZodUnion<readonly [z.ZodString, z.ZodArray<z.ZodString>]>, z.ZodTransform<string[], string | string[]>>>;
    shifts: z.ZodOptional<z.ZodPipe<z.ZodUnion<readonly [z.ZodString, z.ZodArray<z.ZodString>]>, z.ZodTransform<string[], string | string[]>>>;
    languages: z.ZodOptional<z.ZodPipe<z.ZodUnion<readonly [z.ZodString, z.ZodArray<z.ZodString>]>, z.ZodTransform<string[], string | string[]>>>;
    daysOfWeek: z.ZodOptional<z.ZodPipe<z.ZodUnion<readonly [z.ZodString, z.ZodArray<z.ZodUnion<readonly [z.ZodString, z.ZodNumber]>>]>, z.ZodTransform<number[], string | (string | number)[]>>>;
    budgetType: z.ZodOptional<z.ZodEnum<{
        HOURLY: "HOURLY";
        DAILY: "DAILY";
    }>>;
    minRateInr: z.ZodOptional<z.ZodCoercedNumber<unknown>>;
    maxRateInr: z.ZodOptional<z.ZodCoercedNumber<unknown>>;
    dementiaExperienceRequired: z.ZodOptional<z.ZodPipe<z.ZodEnum<{
        0: "0";
        1: "1";
        true: "true";
        false: "false";
    }>, z.ZodTransform<boolean, "0" | "1" | "true" | "false">>>;
    sortBy: z.ZodDefault<z.ZodEnum<{
        newest: "newest";
        rate_desc: "rate_desc";
        rate_asc: "rate_asc";
    }>>;
    page: z.ZodDefault<z.ZodCoercedNumber<unknown>>;
    limit: z.ZodDefault<z.ZodCoercedNumber<unknown>>;
}, z.core.$strip>;
export type OpportunitySearchQuery = z.infer<typeof OpportunitySearchQuerySchema>;
export declare const MarketplaceReportCreateSchema: z.ZodObject<{
    targetType: z.ZodEnum<{
        CAREGIVER_PROFILE: "CAREGIVER_PROFILE";
        CAREGIVER_SERVICE: "CAREGIVER_SERVICE";
        CARE_REQUIREMENT: "CARE_REQUIREMENT";
    }>;
    targetId: z.ZodString;
    reasonCode: z.ZodEnum<{
        OTHER: "OTHER";
        CONTAINS_CONTACT_INFO: "CONTAINS_CONTACT_INFO";
        CONTAINS_PII_PHI: "CONTAINS_PII_PHI";
        SPAM_SCAM: "SPAM_SCAM";
        INAPPROPRIATE_CONTENT: "INAPPROPRIATE_CONTENT";
        MISLEADING_CLAIMS: "MISLEADING_CLAIMS";
    }>;
    details: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
export type MarketplaceReportCreateInput = z.infer<typeof MarketplaceReportCreateSchema>;
export declare function validateRoleStrict(raw?: string | null): CanonicalProfessionalRole | null;
export declare function validateServiceArrays(input: {
    capabilities?: string[];
    specializations?: string[];
    supportedShifts?: string[];
}): {
    capabilities: string[] | undefined;
    specializations: string[] | undefined;
    supportedShifts: string[] | undefined;
};
export declare function validateRequirementArrays(input: {
    requiredCapabilities?: string[];
    requestedShifts?: string[] | null;
    supportNeeds?: string[];
    preferredLanguages?: string[];
}): {
    requiredCapabilities: string[] | undefined;
    requestedShifts: string[] | null | undefined;
    supportNeeds: string[] | undefined;
    preferredLanguages: string[] | undefined;
};
export type { TransportationMode, AvailabilityStatus };
//# sourceMappingURL=marketplace.types.d.ts.map