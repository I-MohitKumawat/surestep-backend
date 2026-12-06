import { z } from 'zod';
import {
  CANONICAL_CAPABILITIES,
  CANONICAL_SHIFTS,
  CARE_REQUEST_RATE_TYPES,
  CARE_REQUEST_SCHEDULE_TYPES,
  type CanonicalCapability,
  type CanonicalShift,
  type CareRequestRateType,
  type CareRequestScheduleType,
} from '../../shared/constants/care.constants';
import {
  AVAILABILITY_STATUSES,
  CANONICAL_PROFESSIONAL_ROLES,
  CAPABILITY_ALIASES,
  MARKETPLACE_REPORT_REASONS,
  SHIFT_ALIASES,
  SPECIALIZATION_ALIASES,
  SUPPORT_NEEDS,
  type AvailabilityStatus,
  type CanonicalProfessionalRole,
  type MarketplaceReportReason,
  type SupportNeed,
  type TransportationMode,
  normalizeRoleId,
  normalizeWithAlias,
} from '../../shared/constants/careTaxonomy';
import { SUPPORTED_LANGUAGE_CODES, normalizePreferredLanguage } from '../../shared/constants/languages';
import { isValidCalendarDate } from './publicationSafety';

// ─── Shared Helpers ───────────────────────────────────────────────────────────

const VALID_CAPABILITIES = new Set<string>(CANONICAL_CAPABILITIES);
const VALID_SHIFTS = new Set<string>(CANONICAL_SHIFTS);
const VALID_ROLES = new Set<string>(CANONICAL_PROFESSIONAL_ROLES);
const VALID_SPECIALIZATIONS = new Set<string>(Object.values(SPECIALIZATION_ALIASES));
const VALID_SUPPORT_NEEDS = new Set<string>(SUPPORT_NEEDS);
const VALID_LANGUAGES = new Set<string>(SUPPORTED_LANGUAGE_CODES);

export function normalizeCanonicalList(
  raw: unknown,
  aliases: Record<string, string>,
  validSet: Set<string>,
  fieldName: string,
): string[] {
  const normalized = normalizeWithAlias(raw, aliases);
  const invalid = normalized.filter((v) => !validSet.has(v));
  if (invalid.length > 0) {
    throw new z.ZodError([
      {
        code: z.ZodIssueCode.custom,
        path: [fieldName],
        message: `Invalid ${fieldName} identifier(s): ${invalid.join(', ')}`,
      },
    ]);
  }
  return normalized;
}

export function normalizeLanguageList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const code = normalizePreferredLanguage(item);
    if (!code || !VALID_LANGUAGES.has(code)) {
      throw new z.ZodError([
        {
          code: z.ZodIssueCode.custom,
          path: ['preferredLanguages'],
          message: `Unsupported language code "${item}"`,
        },
      ]);
    }
    if (!seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

const PositiveRateSchema = z
  .number({ message: 'Rate must be a valid finite number' })
  .finite('Rate must be a finite number')
  .gt(0, 'Rate must be greater than 0')
  .max(100000, 'Rate cannot exceed 100000 INR');

// ─── Caregiver Service Schemas & DTOs ────────────────────────────────────────

export const CaregiverServiceInputSchema = z
  .object({
    title: z.string().trim().max(120).nullable().optional(),
    serviceRole: z.string().trim().max(50).nullable().optional(),
    summary: z.string().trim().max(600).nullable().optional(),
    capabilities: z.array(z.string()).max(10).optional(),
    specializations: z.array(z.string()).max(10).optional(),
    scheduleTypes: z.array(z.enum(CARE_REQUEST_SCHEDULE_TYPES)).max(4).optional(),
    supportedShifts: z.array(z.string()).max(9).optional(),
    rateType: z.enum(CARE_REQUEST_RATE_TYPES).nullable().optional(),
    rateAmountInr: PositiveRateSchema.nullable().optional(),
    secondaryRateType: z.enum(CARE_REQUEST_RATE_TYPES).nullable().optional(),
    secondaryRateAmountInr: PositiveRateSchema.nullable().optional(),
    serviceCity: z.string().trim().max(100).nullable().optional(),
    serviceRadiusKm: z.number().int().min(1).max(200).nullable().optional(),
    isPublished: z.boolean().optional(),
  })
  .strict();

export const CaregiverServiceCreateSchema = CaregiverServiceInputSchema.superRefine((val, ctx) => {
  if ((val.rateType != null) !== (val.rateAmountInr != null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['rateAmountInr'],
      message: 'rateType and rateAmountInr must both be provided together, or both omitted',
    });
  }
  if ((val.secondaryRateType != null) !== (val.secondaryRateAmountInr != null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['secondaryRateAmountInr'],
      message: 'secondaryRateType and secondaryRateAmountInr must both be provided together, or both omitted',
    });
  }
  if (val.secondaryRateType != null && val.rateType == null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['secondaryRateType'],
      message: 'Primary rateType is required when specifying secondaryRateType',
    });
  }
  if (val.secondaryRateType != null && val.rateType != null && val.secondaryRateType === val.rateType) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['secondaryRateType'],
      message: 'secondaryRateType must differ from primary rateType',
    });
  }
});

export const CaregiverServiceUpdateSchema = CaregiverServiceInputSchema;

export const CaregiverServicePublishSchema = z
  .object({
    isPublished: z.boolean(),
  })
  .strict();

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

// ─── Caregiver Availability Schemas & DTOs ───────────────────────────────────

export const AvailabilitySlotInputSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    shiftCode: z.enum(CANONICAL_SHIFTS),
    startTimeLocal: z.string().trim().max(8).nullable().optional(),
    endTimeLocal: z.string().trim().max(8).nullable().optional(),
    spansMidnight: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const PutAvailabilitySchema = z
  .object({
    availabilityStatus: z.enum(AVAILABILITY_STATUSES).nullable().optional(),
    scheduleTimezone: z.string().trim().min(1).max(64).optional(),
    slots: z.array(AvailabilitySlotInputSchema).max(63),
  })
  .strict();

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

// ─── Care Requirements & Opportunities Schemas & DTOs ─────────────────────────

const BudgetInrSchema = z
  .number({ message: 'Budget must be a valid finite number' })
  .finite('Budget must be a finite number')
  .gt(0, 'Budget must be greater than 0')
  .max(100000, 'Budget cannot exceed 100000 INR');

const DateStrSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
  .refine(isValidCalendarDate, 'Invalid calendar date');

export const CareRequirementBaseSchema = z
  .object({
    patientId: z.string().uuid().optional(),
    title: z.string().trim().max(140).nullable().optional(),
    careSummary: z.string().trim().max(1000).nullable().optional(),
    city: z.string().trim().max(100).nullable().optional(),
    generalArea: z.string().trim().max(100).nullable().optional(),
    preferredRole: z.string().trim().max(50).nullable().optional(),
    dementiaExperienceRequired: z.boolean().optional(),
    supportNeeds: z.array(z.string()).max(9).optional(),
    scheduleType: z.enum(CARE_REQUEST_SCHEDULE_TYPES).nullable().optional(),
    requestedShifts: z.array(z.string()).max(9).nullable().optional(),
    daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional(),
    startDate: DateStrSchema.nullable().optional(),
    endDate: DateStrSchema.nullable().optional(),
    scheduleTimezone: z.string().trim().min(1).max(64).optional(),
    requiredCapabilities: z.array(z.string()).max(10).optional(),
    preferredLanguages: z.array(z.string()).max(8).optional(),
    budgetType: z.enum(CARE_REQUEST_RATE_TYPES).nullable().optional(),
    budgetMinInr: BudgetInrSchema.nullable().optional(),
    budgetMaxInr: BudgetInrSchema.nullable().optional(),
    status: z.enum(['DRAFT', 'OPEN', 'PAUSED']).optional(),
    publicVisibilityConsent: z.boolean().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.endDate != null && val.startDate == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['startDate'],
        message: 'startDate is required when endDate is specified',
      });
    }
    if (val.endDate != null && val.startDate != null && val.endDate < val.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endDate'],
        message: 'endDate cannot be earlier than startDate',
      });
    }
    if (val.budgetMinInr != null && val.budgetMaxInr != null && val.budgetMaxInr < val.budgetMinInr) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['budgetMaxInr'],
        message: 'budgetMaxInr must be greater than or equal to budgetMinInr',
      });
    }
    if ((val.budgetMinInr != null || val.budgetMaxInr != null) && val.budgetType === undefined) {
      // Allow partial patch only when budgetType already exists on DB row; full check happens in service
    }
  });

export const CareRequirementPublishSchema = z
  .object({
    publicVisibilityConsent: z.literal(true, {
      error: 'Explicit publicVisibilityConsent = true is required to publish a care requirement',
    }),
  })
  .strict();

export const CareRequirementCloseSchema = z
  .object({
    status: z.enum(['CLOSED', 'FILLED']).default('CLOSED'),
    closedReason: z
      .enum(['HIRED_MATCH', 'NO_LONGER_NEEDED', 'PAUSED_TEMPORARILY', 'OTHER'])
      .optional(),
  })
  .strict();

export const MyRequirementsQuerySchema = z.object({
  patientId: z.string().uuid().optional(),
  status: z.enum(['DRAFT', 'OPEN', 'PAUSED', 'FILLED', 'CLOSED', 'ALL']).optional().default('ALL'),
});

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

export const SavedOpportunitiesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const OpportunitySearchQuerySchema = z
  .object({
    query: z.string().trim().max(100).optional(),
    search: z.string().trim().max(100).optional(),
    city: z.string().trim().max(100).optional(),
    preferredRole: z.string().trim().max(50).optional(),
    scheduleType: z.enum(CARE_REQUEST_SCHEDULE_TYPES).optional(),
    capabilities: z
      .union([z.string(), z.array(z.string())])
      .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
      .optional(),
    supportNeeds: z
      .union([z.string(), z.array(z.string())])
      .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
      .optional(),
    shifts: z
      .union([z.string(), z.array(z.string())])
      .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
      .optional(),
    languages: z
      .union([z.string(), z.array(z.string())])
      .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
      .optional(),
    daysOfWeek: z
      .union([z.string(), z.array(z.union([z.string(), z.number()]))])
      .transform((val) => {
        const arr = Array.isArray(val) ? val : val.split(',');
        return arr.map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      })
      .optional(),
    budgetType: z.enum(CARE_REQUEST_RATE_TYPES).optional(),
    minRateInr: z.coerce.number().finite().positive().max(100000).optional(),
    maxRateInr: z.coerce.number().finite().positive().max(100000).optional(),
    dementiaExperienceRequired: z
      .enum(['true', 'false', '1', '0'])
      .transform((v) => v === 'true' || v === '1')
      .optional(),
    sortBy: z.enum(['newest', 'rate_desc', 'rate_asc']).default('newest'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .superRefine((val, ctx) => {
    if ((val.minRateInr !== undefined || val.maxRateInr !== undefined) && !val.budgetType) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['budgetType'],
        message: 'budgetType (HOURLY or DAILY) is required when filtering by minRateInr or maxRateInr',
      });
    }
    if (val.minRateInr !== undefined && val.maxRateInr !== undefined && val.maxRateInr < val.minRateInr) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxRateInr'],
        message: 'maxRateInr cannot be less than minRateInr',
      });
    }
  });

export type OpportunitySearchQuery = z.infer<typeof OpportunitySearchQuerySchema>;

// ─── Abuse Report Schema ──────────────────────────────────────────────────────

export const MarketplaceReportCreateSchema = z
  .object({
    targetType: z.enum(['CAREGIVER_PROFILE', 'CAREGIVER_SERVICE', 'CARE_REQUIREMENT']),
    targetId: z.string().uuid(),
    reasonCode: z.enum(MARKETPLACE_REPORT_REASONS),
    details: z.string().trim().max(500).optional(),
  })
  .strict();

export type MarketplaceReportCreateInput = z.infer<typeof MarketplaceReportCreateSchema>;

// ─── Profile Validation Helpers (Exported for Service Use) ────────────────────

export function validateRoleStrict(raw?: string | null): CanonicalProfessionalRole | null {
  if (raw === undefined || raw === null || raw.trim() === '') return null;
  const canonical = normalizeRoleId(raw);
  if (!canonical || !VALID_ROLES.has(canonical)) {
    throw new z.ZodError([
      {
        code: z.ZodIssueCode.custom,
        path: ['serviceRole'],
        message: `Unsupported role "${raw}". Must be one of: ${CANONICAL_PROFESSIONAL_ROLES.join(', ')}`,
      },
    ]);
  }
  return canonical as CanonicalProfessionalRole;
}

export function validateServiceArrays(input: {
  capabilities?: string[];
  specializations?: string[];
  supportedShifts?: string[];
}) {
  return {
    capabilities: input.capabilities
      ? normalizeCanonicalList(input.capabilities, CAPABILITY_ALIASES, VALID_CAPABILITIES, 'capabilities')
      : undefined,
    specializations: input.specializations
      ? normalizeCanonicalList(input.specializations, SPECIALIZATION_ALIASES, VALID_SPECIALIZATIONS, 'specializations')
      : undefined,
    supportedShifts: input.supportedShifts
      ? normalizeCanonicalList(input.supportedShifts, SHIFT_ALIASES, VALID_SHIFTS, 'supportedShifts')
      : undefined,
  };
}

export function validateRequirementArrays(input: {
  requiredCapabilities?: string[];
  requestedShifts?: string[] | null;
  supportNeeds?: string[];
  preferredLanguages?: string[];
}) {
  const supportNeeds = input.supportNeeds
    ? normalizeCanonicalList(
        input.supportNeeds,
        Object.fromEntries(SUPPORT_NEEDS.map((s) => [s, s])),
        VALID_SUPPORT_NEEDS,
        'supportNeeds',
      )
    : undefined;
  return {
    requiredCapabilities: input.requiredCapabilities
      ? normalizeCanonicalList(
          input.requiredCapabilities,
          CAPABILITY_ALIASES,
          VALID_CAPABILITIES,
          'requiredCapabilities',
        )
      : undefined,
    requestedShifts:
      input.requestedShifts === null
        ? null
        : input.requestedShifts
          ? normalizeCanonicalList(input.requestedShifts, SHIFT_ALIASES, VALID_SHIFTS, 'requestedShifts')
          : undefined,
    supportNeeds,
    preferredLanguages: input.preferredLanguages ? normalizeLanguageList(input.preferredLanguages) : undefined,
  };
}

export type { TransportationMode, AvailabilityStatus };
