"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MarketplaceReportCreateSchema = exports.OpportunitySearchQuerySchema = exports.SavedOpportunitiesQuerySchema = exports.MyRequirementsQuerySchema = exports.CareRequirementCloseSchema = exports.CareRequirementPublishSchema = exports.CareRequirementBaseSchema = exports.PutAvailabilitySchema = exports.AvailabilitySlotInputSchema = exports.CaregiverServicePublishSchema = exports.CaregiverServiceUpdateSchema = exports.CaregiverServiceCreateSchema = exports.CaregiverServiceInputSchema = void 0;
exports.normalizeCanonicalList = normalizeCanonicalList;
exports.normalizeLanguageList = normalizeLanguageList;
exports.validateRoleStrict = validateRoleStrict;
exports.validateServiceArrays = validateServiceArrays;
exports.validateRequirementArrays = validateRequirementArrays;
const zod_1 = require("zod");
const care_constants_1 = require("../../shared/constants/care.constants");
const careTaxonomy_1 = require("../../shared/constants/careTaxonomy");
const languages_1 = require("../../shared/constants/languages");
const publicationSafety_1 = require("./publicationSafety");
// ─── Shared Helpers ───────────────────────────────────────────────────────────
const VALID_CAPABILITIES = new Set(care_constants_1.CANONICAL_CAPABILITIES);
const VALID_SHIFTS = new Set(care_constants_1.CANONICAL_SHIFTS);
const VALID_ROLES = new Set(careTaxonomy_1.CANONICAL_PROFESSIONAL_ROLES);
const VALID_SPECIALIZATIONS = new Set(Object.values(careTaxonomy_1.SPECIALIZATION_ALIASES));
const VALID_SUPPORT_NEEDS = new Set(careTaxonomy_1.SUPPORT_NEEDS);
const VALID_LANGUAGES = new Set(languages_1.SUPPORTED_LANGUAGE_CODES);
function normalizeCanonicalList(raw, aliases, validSet, fieldName) {
    const normalized = (0, careTaxonomy_1.normalizeWithAlias)(raw, aliases);
    const invalid = normalized.filter((v) => !validSet.has(v));
    if (invalid.length > 0) {
        throw new zod_1.z.ZodError([
            {
                code: zod_1.z.ZodIssueCode.custom,
                path: [fieldName],
                message: `Invalid ${fieldName} identifier(s): ${invalid.join(', ')}`,
            },
        ]);
    }
    return normalized;
}
function normalizeLanguageList(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
        if (typeof item !== 'string')
            continue;
        const code = (0, languages_1.normalizePreferredLanguage)(item);
        if (!code || !VALID_LANGUAGES.has(code)) {
            throw new zod_1.z.ZodError([
                {
                    code: zod_1.z.ZodIssueCode.custom,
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
const PositiveRateSchema = zod_1.z
    .number({ message: 'Rate must be a valid finite number' })
    .finite('Rate must be a finite number')
    .gt(0, 'Rate must be greater than 0')
    .max(100000, 'Rate cannot exceed 100000 INR');
// ─── Caregiver Service Schemas & DTOs ────────────────────────────────────────
exports.CaregiverServiceInputSchema = zod_1.z
    .object({
    title: zod_1.z.string().trim().max(120).nullable().optional(),
    serviceRole: zod_1.z.string().trim().max(50).nullable().optional(),
    summary: zod_1.z.string().trim().max(600).nullable().optional(),
    capabilities: zod_1.z.array(zod_1.z.string()).max(10).optional(),
    specializations: zod_1.z.array(zod_1.z.string()).max(10).optional(),
    scheduleTypes: zod_1.z.array(zod_1.z.enum(care_constants_1.CARE_REQUEST_SCHEDULE_TYPES)).max(4).optional(),
    supportedShifts: zod_1.z.array(zod_1.z.string()).max(9).optional(),
    rateType: zod_1.z.enum(care_constants_1.CARE_REQUEST_RATE_TYPES).nullable().optional(),
    rateAmountInr: PositiveRateSchema.nullable().optional(),
    secondaryRateType: zod_1.z.enum(care_constants_1.CARE_REQUEST_RATE_TYPES).nullable().optional(),
    secondaryRateAmountInr: PositiveRateSchema.nullable().optional(),
    serviceCity: zod_1.z.string().trim().max(100).nullable().optional(),
    serviceRadiusKm: zod_1.z.number().int().min(1).max(200).nullable().optional(),
    isPublished: zod_1.z.boolean().optional(),
})
    .strict();
exports.CaregiverServiceCreateSchema = exports.CaregiverServiceInputSchema.superRefine((val, ctx) => {
    if ((val.rateType != null) !== (val.rateAmountInr != null)) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['rateAmountInr'],
            message: 'rateType and rateAmountInr must both be provided together, or both omitted',
        });
    }
    if ((val.secondaryRateType != null) !== (val.secondaryRateAmountInr != null)) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['secondaryRateAmountInr'],
            message: 'secondaryRateType and secondaryRateAmountInr must both be provided together, or both omitted',
        });
    }
    if (val.secondaryRateType != null && val.rateType == null) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['secondaryRateType'],
            message: 'Primary rateType is required when specifying secondaryRateType',
        });
    }
    if (val.secondaryRateType != null && val.rateType != null && val.secondaryRateType === val.rateType) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['secondaryRateType'],
            message: 'secondaryRateType must differ from primary rateType',
        });
    }
});
exports.CaregiverServiceUpdateSchema = exports.CaregiverServiceInputSchema;
exports.CaregiverServicePublishSchema = zod_1.z
    .object({
    isPublished: zod_1.z.boolean(),
})
    .strict();
// ─── Caregiver Availability Schemas & DTOs ───────────────────────────────────
exports.AvailabilitySlotInputSchema = zod_1.z
    .object({
    dayOfWeek: zod_1.z.number().int().min(0).max(6),
    shiftCode: zod_1.z.enum(care_constants_1.CANONICAL_SHIFTS),
    startTimeLocal: zod_1.z.string().trim().max(8).nullable().optional(),
    endTimeLocal: zod_1.z.string().trim().max(8).nullable().optional(),
    spansMidnight: zod_1.z.boolean().optional(),
    isActive: zod_1.z.boolean().optional(),
})
    .strict();
exports.PutAvailabilitySchema = zod_1.z
    .object({
    availabilityStatus: zod_1.z.enum(careTaxonomy_1.AVAILABILITY_STATUSES).nullable().optional(),
    scheduleTimezone: zod_1.z.string().trim().min(1).max(64).optional(),
    slots: zod_1.z.array(exports.AvailabilitySlotInputSchema).max(63),
})
    .strict();
// ─── Care Requirements & Opportunities Schemas & DTOs ─────────────────────────
const BudgetInrSchema = zod_1.z
    .number({ message: 'Budget must be a valid finite number' })
    .finite('Budget must be a finite number')
    .gt(0, 'Budget must be greater than 0')
    .max(100000, 'Budget cannot exceed 100000 INR');
const DateStrSchema = zod_1.z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
    .refine(publicationSafety_1.isValidCalendarDate, 'Invalid calendar date');
exports.CareRequirementBaseSchema = zod_1.z
    .object({
    patientId: zod_1.z.string().uuid().optional(),
    title: zod_1.z.string().trim().max(140).nullable().optional(),
    careSummary: zod_1.z.string().trim().max(1000).nullable().optional(),
    city: zod_1.z.string().trim().max(100).nullable().optional(),
    generalArea: zod_1.z.string().trim().max(100).nullable().optional(),
    preferredRole: zod_1.z.string().trim().max(50).nullable().optional(),
    dementiaExperienceRequired: zod_1.z.boolean().optional(),
    supportNeeds: zod_1.z.array(zod_1.z.string()).max(9).optional(),
    scheduleType: zod_1.z.enum(care_constants_1.CARE_REQUEST_SCHEDULE_TYPES).nullable().optional(),
    requestedShifts: zod_1.z.array(zod_1.z.string()).max(9).nullable().optional(),
    daysOfWeek: zod_1.z.array(zod_1.z.number().int().min(0).max(6)).max(7).nullable().optional(),
    startDate: DateStrSchema.nullable().optional(),
    endDate: DateStrSchema.nullable().optional(),
    scheduleTimezone: zod_1.z.string().trim().min(1).max(64).optional(),
    requiredCapabilities: zod_1.z.array(zod_1.z.string()).max(10).optional(),
    preferredLanguages: zod_1.z.array(zod_1.z.string()).max(8).optional(),
    budgetType: zod_1.z.enum(care_constants_1.CARE_REQUEST_RATE_TYPES).nullable().optional(),
    budgetMinInr: BudgetInrSchema.nullable().optional(),
    budgetMaxInr: BudgetInrSchema.nullable().optional(),
    status: zod_1.z.enum(['DRAFT', 'OPEN', 'PAUSED']).optional(),
    publicVisibilityConsent: zod_1.z.boolean().optional(),
})
    .strict()
    .superRefine((val, ctx) => {
    if (val.endDate != null && val.startDate == null) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['startDate'],
            message: 'startDate is required when endDate is specified',
        });
    }
    if (val.endDate != null && val.startDate != null && val.endDate < val.startDate) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['endDate'],
            message: 'endDate cannot be earlier than startDate',
        });
    }
    if (val.budgetMinInr != null && val.budgetMaxInr != null && val.budgetMaxInr < val.budgetMinInr) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['budgetMaxInr'],
            message: 'budgetMaxInr must be greater than or equal to budgetMinInr',
        });
    }
    if ((val.budgetMinInr != null || val.budgetMaxInr != null) && val.budgetType === undefined) {
        // Allow partial patch only when budgetType already exists on DB row; full check happens in service
    }
});
exports.CareRequirementPublishSchema = zod_1.z
    .object({
    publicVisibilityConsent: zod_1.z.literal(true, {
        error: 'Explicit publicVisibilityConsent = true is required to publish a care requirement',
    }),
})
    .strict();
exports.CareRequirementCloseSchema = zod_1.z
    .object({
    status: zod_1.z.enum(['CLOSED', 'FILLED']).default('CLOSED'),
    closedReason: zod_1.z
        .enum(['HIRED_MATCH', 'NO_LONGER_NEEDED', 'PAUSED_TEMPORARILY', 'OTHER'])
        .optional(),
})
    .strict();
exports.MyRequirementsQuerySchema = zod_1.z.object({
    patientId: zod_1.z.string().uuid().optional(),
    status: zod_1.z.enum(['DRAFT', 'OPEN', 'PAUSED', 'FILLED', 'CLOSED', 'ALL']).optional().default('ALL'),
});
exports.SavedOpportunitiesQuerySchema = zod_1.z.object({
    page: zod_1.z.coerce.number().int().min(1).default(1),
    limit: zod_1.z.coerce.number().int().min(1).max(50).default(20),
});
exports.OpportunitySearchQuerySchema = zod_1.z
    .object({
    query: zod_1.z.string().trim().max(100).optional(),
    search: zod_1.z.string().trim().max(100).optional(),
    city: zod_1.z.string().trim().max(100).optional(),
    preferredRole: zod_1.z.string().trim().max(50).optional(),
    scheduleType: zod_1.z.enum(care_constants_1.CARE_REQUEST_SCHEDULE_TYPES).optional(),
    capabilities: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.string())])
        .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
        .optional(),
    supportNeeds: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.string())])
        .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
        .optional(),
    shifts: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.string())])
        .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
        .optional(),
    languages: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.string())])
        .transform((val) => (Array.isArray(val) ? val : val.split(',').map((s) => s.trim()).filter(Boolean)))
        .optional(),
    daysOfWeek: zod_1.z
        .union([zod_1.z.string(), zod_1.z.array(zod_1.z.union([zod_1.z.string(), zod_1.z.number()]))])
        .transform((val) => {
        const arr = Array.isArray(val) ? val : val.split(',');
        return arr.map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
    })
        .optional(),
    budgetType: zod_1.z.enum(care_constants_1.CARE_REQUEST_RATE_TYPES).optional(),
    minRateInr: zod_1.z.coerce.number().finite().positive().max(100000).optional(),
    maxRateInr: zod_1.z.coerce.number().finite().positive().max(100000).optional(),
    dementiaExperienceRequired: zod_1.z
        .enum(['true', 'false', '1', '0'])
        .transform((v) => v === 'true' || v === '1')
        .optional(),
    sortBy: zod_1.z.enum(['newest', 'rate_desc', 'rate_asc']).default('newest'),
    page: zod_1.z.coerce.number().int().min(1).default(1),
    limit: zod_1.z.coerce.number().int().min(1).max(50).default(20),
})
    .superRefine((val, ctx) => {
    if ((val.minRateInr !== undefined || val.maxRateInr !== undefined) && !val.budgetType) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['budgetType'],
            message: 'budgetType (HOURLY or DAILY) is required when filtering by minRateInr or maxRateInr',
        });
    }
    if (val.minRateInr !== undefined && val.maxRateInr !== undefined && val.maxRateInr < val.minRateInr) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['maxRateInr'],
            message: 'maxRateInr cannot be less than minRateInr',
        });
    }
});
// ─── Abuse Report Schema ──────────────────────────────────────────────────────
exports.MarketplaceReportCreateSchema = zod_1.z
    .object({
    targetType: zod_1.z.enum(['CAREGIVER_PROFILE', 'CAREGIVER_SERVICE', 'CARE_REQUIREMENT']),
    targetId: zod_1.z.string().uuid(),
    reasonCode: zod_1.z.enum(careTaxonomy_1.MARKETPLACE_REPORT_REASONS),
    details: zod_1.z.string().trim().max(500).optional(),
})
    .strict();
// ─── Profile Validation Helpers (Exported for Service Use) ────────────────────
function validateRoleStrict(raw) {
    if (raw === undefined || raw === null || raw.trim() === '')
        return null;
    const canonical = (0, careTaxonomy_1.normalizeRoleId)(raw);
    if (!canonical || !VALID_ROLES.has(canonical)) {
        throw new zod_1.z.ZodError([
            {
                code: zod_1.z.ZodIssueCode.custom,
                path: ['serviceRole'],
                message: `Unsupported role "${raw}". Must be one of: ${careTaxonomy_1.CANONICAL_PROFESSIONAL_ROLES.join(', ')}`,
            },
        ]);
    }
    return canonical;
}
function validateServiceArrays(input) {
    return {
        capabilities: input.capabilities
            ? normalizeCanonicalList(input.capabilities, careTaxonomy_1.CAPABILITY_ALIASES, VALID_CAPABILITIES, 'capabilities')
            : undefined,
        specializations: input.specializations
            ? normalizeCanonicalList(input.specializations, careTaxonomy_1.SPECIALIZATION_ALIASES, VALID_SPECIALIZATIONS, 'specializations')
            : undefined,
        supportedShifts: input.supportedShifts
            ? normalizeCanonicalList(input.supportedShifts, careTaxonomy_1.SHIFT_ALIASES, VALID_SHIFTS, 'supportedShifts')
            : undefined,
    };
}
function validateRequirementArrays(input) {
    const supportNeeds = input.supportNeeds
        ? normalizeCanonicalList(input.supportNeeds, Object.fromEntries(careTaxonomy_1.SUPPORT_NEEDS.map((s) => [s, s])), VALID_SUPPORT_NEEDS, 'supportNeeds')
        : undefined;
    return {
        requiredCapabilities: input.requiredCapabilities
            ? normalizeCanonicalList(input.requiredCapabilities, careTaxonomy_1.CAPABILITY_ALIASES, VALID_CAPABILITIES, 'requiredCapabilities')
            : undefined,
        requestedShifts: input.requestedShifts === null
            ? null
            : input.requestedShifts
                ? normalizeCanonicalList(input.requestedShifts, careTaxonomy_1.SHIFT_ALIASES, VALID_SHIFTS, 'requestedShifts')
                : undefined,
        supportNeeds,
        preferredLanguages: input.preferredLanguages ? normalizeLanguageList(input.preferredLanguages) : undefined,
    };
}
//# sourceMappingURL=marketplace.types.js.map