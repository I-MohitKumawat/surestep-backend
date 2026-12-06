/**
 * SureStep — shared/constants/careTaxonomy.ts
 * Canonical identifiers and alias normalizers for caregiver roles, specializations,
 * capabilities, shift availability, transportation modes, support needs, and moderation.
 */
export declare const CANONICAL_PROFESSIONAL_ROLES: readonly ["DEMENTIA_SPECIALIST", "GERIATRIC_CAREGIVER", "NURSE_CLINICAL", "GENERAL_CAREGIVER", "PALLIATIVE_CARE", "COMPANION", "OTHER"];
export type CanonicalProfessionalRole = (typeof CANONICAL_PROFESSIONAL_ROLES)[number];
export declare const TRANSPORTATION_MODES: readonly ["OWN_VEHICLE", "PUBLIC_TRANSPORT", "NONE"];
export type TransportationMode = (typeof TRANSPORTATION_MODES)[number];
export declare const AVAILABILITY_STATUSES: readonly ["AVAILABLE", "LIMITED", "PAUSED"];
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];
export declare const SUPPORT_NEEDS: readonly ["memory_prompts", "mobility_aid", "sundowning_support", "wandering_risk", "daily_routines", "companionship", "meal_assistance", "overnight_monitoring", "post_hospital_recovery"];
export type SupportNeed = (typeof SUPPORT_NEEDS)[number];
export declare const MARKETPLACE_REPORT_REASONS: readonly ["CONTAINS_CONTACT_INFO", "CONTAINS_PII_PHI", "SPAM_SCAM", "INAPPROPRIATE_CONTENT", "MISLEADING_CLAIMS", "OTHER"];
export type MarketplaceReportReason = (typeof MARKETPLACE_REPORT_REASONS)[number];
export declare const ROLE_ALIASES: Record<string, CanonicalProfessionalRole>;
export declare const SPECIALIZATION_ALIASES: Record<string, string>;
export declare const SHIFT_ALIASES: Record<string, string>;
export declare const CAPABILITY_ALIASES: Record<string, string>;
export declare const TRANSPORTATION_MODE_ALIASES: Record<string, TransportationMode>;
export declare function normalizeRoleId(raw?: string | null): string | null;
export declare function normalizeTransportationMode(raw?: string | null): TransportationMode | null | undefined;
export declare function normalizeWithAlias(values: unknown, aliases: Record<string, string>): string[];
/**
 * Expands filter inputs to include both normalized canonical IDs and raw/alias terms
 * so queries match both canonical rows and historical pre-CG-00 rows.
 */
export declare function expandFilterAliases(values: string[], aliases: Record<string, string>): string[];
//# sourceMappingURL=careTaxonomy.d.ts.map