"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.UpsertPatientProfileSchema = void 0;
exports.getMe = getMe;
exports.updateMe = updateMe;
exports.updateMyPreferences = updateMyPreferences;
exports.upsertPatientProfile = upsertPatientProfile;
exports.updatePatientCapabilities = updatePatientCapabilities;
exports.getPatientProfile = getPatientProfile;
exports.getMyCaregiverProfile = getMyCaregiverProfile;
exports.upsertCaregiverProfile = upsertCaregiverProfile;
exports.updateCaregiverVisibility = updateCaregiverVisibility;
exports.getCaregiverProfile = getCaregiverProfile;
exports.upsertFamilyProfile = upsertFamilyProfile;
exports.deleteMe = deleteMe;
exports.changePhone = changePhone;
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const languages_1 = require("../../shared/constants/languages");
const careTaxonomy_1 = require("../../shared/constants/careTaxonomy");
const publicationSafety_1 = require("../marketplace/publicationSafety");
const svc = __importStar(require("./users.service"));
const zod_1 = require("zod");
const UpdateMeSchema = zod_1.z.object({
    name: zod_1.z.string().min(1).max(100).optional(),
    preferred_language: languages_1.PreferredLanguageSchema.optional(),
    city: zod_1.z.string().max(100).optional(),
    date_of_birth: zod_1.z.string().optional(),
    gender: zod_1.z.string().max(20).optional(),
    photo_url: zod_1.z.string().optional(),
    suppress_early_routine_confirmation: zod_1.z.boolean().optional(),
    suppressEarlyRoutineConfirmation: zod_1.z.boolean().optional(),
});
const UpdateMyPreferencesSchema = zod_1.z
    .object({
    suppress_early_routine_confirmation: zod_1.z.boolean().optional(),
    suppressEarlyRoutineConfirmation: zod_1.z.boolean().optional(),
})
    .strict();
async function getMe(req, res) {
    const result = await svc.getMe(req.user.id);
    (0, response_1.ok)(res, result);
}
async function updateMe(req, res) {
    const parsed = UpdateMeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
        const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Validation failed';
        throw new AppError_1.AppError('VALIDATION_ERROR', message, 422);
    }
    const { suppressEarlyRoutineConfirmation, suppress_early_routine_confirmation, ...rest } = parsed.data;
    const suppressEarly = suppress_early_routine_confirmation ?? suppressEarlyRoutineConfirmation;
    const user = await svc.updateMe(req.user.id, {
        ...rest,
        ...(suppressEarly !== undefined ? { suppress_early_routine_confirmation: suppressEarly } : {}),
    });
    (0, response_1.ok)(res, {
        user,
        preferences: {
            suppressEarlyRoutineConfirmation: Boolean(user.suppress_early_routine_confirmation),
        },
    });
}
async function updateMyPreferences(req, res) {
    const parsed = UpdateMyPreferencesSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
        const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid preferences payload';
        throw new AppError_1.AppError('VALIDATION_ERROR', message, 422);
    }
    const suppressEarly = parsed.data.suppress_early_routine_confirmation ?? parsed.data.suppressEarlyRoutineConfirmation;
    if (suppressEarly === undefined) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'No user preference provided', 422);
    }
    const user = await svc.updateMe(req.user.id, {
        suppress_early_routine_confirmation: suppressEarly,
    });
    (0, response_1.ok)(res, {
        preferences: {
            suppressEarlyRoutineConfirmation: Boolean(user.suppress_early_routine_confirmation),
        },
    });
}
// ─── Patient Profile ─────────────────────────────────────────────────────────
const PatientMedicationItemSchema = zod_1.z.object({
    id: zod_1.z.string().trim().min(1, 'Medication id cannot be empty').max(100).optional(),
    name: zod_1.z.string().trim().min(1, 'Medication name is required').max(150),
    dosage: zod_1.z.string().trim().max(100).optional(),
    times_of_day: zod_1.z.array(zod_1.z.string().trim().min(1, 'Medication timing cannot be empty').max(50)).optional(),
    timing: zod_1.z.string().trim().min(1).max(50).optional(),
    frequency: zod_1.z.string().trim().min(1).max(50).optional(),
    instructions: zod_1.z.string().trim().max(500).nullable().optional(),
});
exports.UpsertPatientProfileSchema = zod_1.z
    .object({
    name: zod_1.z.string().trim().min(1).max(100).optional(),
    date_of_birth: zod_1.z.string().nullable().optional(),
    gender: zod_1.z.string().max(20).nullable().optional(),
    preferred_language: languages_1.PreferredLanguageSchema.optional(),
    city: zod_1.z.string().max(100).nullable().optional(),
    location: zod_1.z.string().max(100).nullable().optional(),
    emergency_contact_name: zod_1.z.string().max(100).nullable().optional(),
    emergency_contact_phone: zod_1.z.string().max(20).nullable().optional(),
    emergency_contact_relation: zod_1.z.string().max(50).nullable().optional(),
    diagnosis: zod_1.z.string().max(100).nullable().optional(),
    diagnosis_date: zod_1.z.string().nullable().optional(),
    severity_level: zod_1.z.string().max(30).nullable().optional(),
    living_arrangement: zod_1.z.string().max(50).nullable().optional(),
    care_needs: zod_1.z.array(zod_1.z.string()).optional(),
    safety_concerns: zod_1.z.array(zod_1.z.string()).optional(),
    communication_preferences: zod_1.z.array(zod_1.z.string()).optional(),
    other_conditions: zod_1.z.array(zod_1.z.string()).optional(),
    onboarding_source: zod_1.z.string().max(30).optional(),
    takes_medication: zod_1.z.boolean().nullable().optional(),
    medications: zod_1.z.array(PatientMedicationItemSchema).optional(),
    known_triggers: zod_1.z.array(zod_1.z.string()).optional(),
    comfort_items: zod_1.z.array(zod_1.z.string()).optional(),
    favourite_songs: zod_1.z.array(zod_1.z.any()).optional(),
    cognitive_baseline_date: zod_1.z.string().nullable().optional(),
    nimhans_patient_id: zod_1.z.string().max(50).nullable().optional(),
})
    .passthrough()
    .superRefine((data, ctx) => {
    if (data.takes_medication === false && data.medications !== undefined && data.medications.length > 0) {
        ctx.addIssue({
            code: 'custom',
            path: ['medications'],
            message: 'medications must be empty when takes_medication is false',
        });
    }
});
async function upsertPatientProfile(req, res) {
    if (req.user.role !== 'PATIENT')
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only patients can update patient profiles', 403);
    const parsed = exports.UpsertPatientProfileSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
        const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid patient profile payload';
        throw new AppError_1.AppError('VALIDATION_ERROR', message, 422);
    }
    const profile = await svc.upsertPatientProfile(req.user.id, parsed.data);
    (0, response_1.ok)(res, { profile });
}
const UpdatePatientCapabilitiesSchema = zod_1.z
    .object({
    can_manage_own_routines: zod_1.z.boolean().optional(),
    manageOwnRoutines: zod_1.z.boolean().optional(),
    can_find_caregivers: zod_1.z.boolean().optional(),
    findCaregivers: zod_1.z.boolean().optional(),
    location_sharing_enabled: zod_1.z.boolean().optional(),
    locationSharingEnabled: zod_1.z.boolean().optional(),
})
    .strict();
async function updatePatientCapabilities(req, res) {
    if (req.user.role !== 'PATIENT') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only patients may update their capability settings', 403);
    }
    const parsed = UpdatePatientCapabilitiesSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
        const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid capability update';
        throw new AppError_1.AppError('VALIDATION_ERROR', message, 422);
    }
    const canManageOwnRoutines = parsed.data.can_manage_own_routines ?? parsed.data.manageOwnRoutines;
    const canFindCaregivers = parsed.data.can_find_caregivers ?? parsed.data.findCaregivers;
    const locationSharingEnabled = parsed.data.location_sharing_enabled ?? parsed.data.locationSharingEnabled;
    if (canManageOwnRoutines === undefined &&
        canFindCaregivers === undefined &&
        locationSharingEnabled === undefined) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'No capability setting provided', 422);
    }
    const capabilities = await svc.updatePatientCapabilities(req.user.id, {
        can_manage_own_routines: canManageOwnRoutines,
        can_find_caregivers: canFindCaregivers,
        location_sharing_enabled: locationSharingEnabled,
    });
    (0, response_1.ok)(res, { capabilities });
}
async function getPatientProfile(req, res) {
    const profile = await svc.getPatientProfile(req.params.id);
    (0, response_1.ok)(res, { profile });
}
// ─── Caregiver Profile ───────────────────────────────────────────────────────
const FORBIDDEN_CAREGIVER_PROFILE_KEYS = [
    'is_verified',
    'isVerified',
    'verification_status',
    'verificationStatus',
    'verification_notes',
    'verificationNotes',
    'verification_method',
    'verificationMethod',
    'verification_date',
    'verificationDate',
    'rating',
    'rating_count',
    'ratingCount',
    'patients_handled',
    'patientsHandled',
    'emergency_response',
    'emergencyResponse',
    'can_assist_nearby',
    'canAssistNearby',
];
const PositiveOptionalRateSchema = zod_1.z
    .number({ message: 'Rate must be a finite number' })
    .finite('Rate must be a finite number')
    .gt(0, 'Rate must be greater than 0')
    .max(100000, 'Rate cannot exceed 100000 INR')
    .nullable()
    .optional();
const UpsertCaregiverProfileSchema = zod_1.z
    .object({
    headline: zod_1.z.string().trim().max(140, 'Headline cannot exceed 140 characters').nullable().optional(),
    professional_role: zod_1.z.string().trim().max(50).nullable().optional(),
    professionalRole: zod_1.z.string().trim().max(50).nullable().optional(),
    bio: zod_1.z.string().trim().max(2000).nullable().optional(),
    aboutMe: zod_1.z.string().trim().max(2000).nullable().optional(),
    years_of_experience: zod_1.z.number().int().min(0).max(60).nullable().optional(),
    yearsExperience: zod_1.z.number().int().min(0).max(60).nullable().optional(),
    dementia_experience_years: zod_1.z.number().int().min(0).max(60).nullable().optional(),
    dementiaExperienceYears: zod_1.z.number().int().min(0).max(60).nullable().optional(),
    has_dementia_training: zod_1.z.boolean().nullable().optional(),
    hasDementiaTraining: zod_1.z.boolean().nullable().optional(),
    care_capabilities: zod_1.z.array(zod_1.z.string()).max(20).optional(),
    careCapabilities: zod_1.z.array(zod_1.z.string()).max(20).optional(),
    specializations: zod_1.z.array(zod_1.z.string()).max(20).optional(),
    specs: zod_1.z.array(zod_1.z.string()).max(20).optional(),
    qualifications: zod_1.z.array(zod_1.z.any()).max(20).optional(),
    languages_spoken: zod_1.z.array(zod_1.z.string()).max(15).optional(),
    languagesSpoken: zod_1.z.array(zod_1.z.string()).max(15).optional(),
    availability_types: zod_1.z.array(zod_1.z.string()).max(20).optional(),
    availabilityTypes: zod_1.z.array(zod_1.z.string()).max(20).optional(),
    service_city: zod_1.z.string().trim().max(100).nullable().optional(),
    serviceCity: zod_1.z.string().trim().max(100).nullable().optional(),
    service_radius_km: zod_1.z.number().int().min(1).max(200).nullable().optional(),
    serviceRadiusKm: zod_1.z.number().int().min(1).max(200).nullable().optional(),
    max_patients: zod_1.z.number().int().min(1).max(20).nullable().optional(),
    maxPatients: zod_1.z.number().int().min(1).max(20).nullable().optional(),
    hourly_rate: PositiveOptionalRateSchema,
    hourlyRate: PositiveOptionalRateSchema,
    daily_rate: PositiveOptionalRateSchema,
    dailyRate: PositiveOptionalRateSchema,
    transportation_mode: zod_1.z.string().trim().max(40).nullable().optional(),
    transportationMode: zod_1.z.string().trim().max(40).nullable().optional(),
    availability_status: zod_1.z.enum(careTaxonomy_1.AVAILABILITY_STATUSES).nullable().optional(),
    availabilityStatus: zod_1.z.enum(careTaxonomy_1.AVAILABILITY_STATUSES).nullable().optional(),
    schedule_timezone: zod_1.z.string().trim().max(64).optional(),
    scheduleTimezone: zod_1.z.string().trim().max(64).optional(),
    directory_visible_consent: zod_1.z.boolean().optional(),
    directoryVisibleConsent: zod_1.z.boolean().optional(),
    is_discoverable: zod_1.z.boolean().nullable().optional(),
    isDiscoverable: zod_1.z.boolean().nullable().optional(),
})
    .passthrough()
    .superRefine((data, ctx) => {
    const yearsExp = data.years_of_experience ?? data.yearsExperience;
    const dementiaExp = data.dementia_experience_years ?? data.dementiaExperienceYears;
    if (yearsExp !== undefined && yearsExp !== null && dementiaExp !== undefined && dementiaExp !== null && dementiaExp > yearsExp) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            path: ['dementia_experience_years'],
            message: 'Dementia experience cannot exceed total experience',
        });
    }
    const rawTransport = data.transportation_mode !== undefined ? data.transportation_mode : data.transportationMode;
    if (rawTransport !== undefined && rawTransport !== null) {
        const normalized = (0, careTaxonomy_1.normalizeTransportationMode)(rawTransport);
        if (normalized === undefined) {
            ctx.addIssue({
                code: zod_1.z.ZodIssueCode.custom,
                path: ['transportation_mode'],
                message: `transportation_mode must be one of: ${careTaxonomy_1.TRANSPORTATION_MODES.join(', ')}`,
            });
        }
    }
    const tz = data.schedule_timezone ?? data.scheduleTimezone;
    if (tz !== undefined) {
        (0, publicationSafety_1.assertValidTimezone)(tz);
    }
});
const PatchCaregiverVisibilitySchema = zod_1.z
    .object({
    directory_visible_consent: zod_1.z.boolean().optional(),
    directoryVisibleConsent: zod_1.z.boolean().optional(),
    availability_status: zod_1.z.enum(careTaxonomy_1.AVAILABILITY_STATUSES).nullable().optional(),
    availabilityStatus: zod_1.z.enum(careTaxonomy_1.AVAILABILITY_STATUSES).nullable().optional(),
})
    .strict()
    .superRefine((data, ctx) => {
    const hasConsent = data.directory_visible_consent !== undefined || data.directoryVisibleConsent !== undefined;
    const hasAvail = data.availability_status !== undefined || data.availabilityStatus !== undefined;
    if (!hasConsent && !hasAvail) {
        ctx.addIssue({
            code: zod_1.z.ZodIssueCode.custom,
            message: 'At least one visibility or availabilityStatus setting must be provided',
        });
    }
});
async function getMyCaregiverProfile(req, res) {
    if (req.user.role !== 'CAREGIVER') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only caregivers can access self caregiver profile', 403);
    }
    const result = await svc.getMyCaregiverProfile(req.user.id);
    (0, response_1.ok)(res, result);
}
async function upsertCaregiverProfile(req, res) {
    if (req.user.role !== 'CAREGIVER')
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only caregivers can update caregiver profiles', 403);
    const rawBody = (req.body || {});
    const forbiddenKeys = FORBIDDEN_CAREGIVER_PROFILE_KEYS.filter((k) => rawBody[k] !== undefined);
    if (forbiddenKeys.length > 0) {
        throw new AppError_1.AppError('INVALID_PROFILE_FIELDS', `Protected or retired fields cannot be set by caregiver clients: ${forbiddenKeys.join(', ')}`, 422);
    }
    const parsed = UpsertCaregiverProfileSchema.safeParse(rawBody);
    if (!parsed.success) {
        const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid caregiver profile payload';
        throw new AppError_1.AppError('VALIDATION_ERROR', message, 422);
    }
    const profile = await svc.upsertCaregiverProfile(req.user.id, parsed.data);
    (0, response_1.ok)(res, { profile });
}
async function updateCaregiverVisibility(req, res) {
    if (req.user.role !== 'CAREGIVER') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only caregivers can update visibility settings', 403);
    }
    const parsed = PatchCaregiverVisibilitySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
        const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid visibility update';
        throw new AppError_1.AppError('VALIDATION_ERROR', message, 422);
    }
    const result = await svc.updateCaregiverVisibility(req.user.id, parsed.data);
    (0, response_1.ok)(res, result);
}
async function getCaregiverProfile(req, res) {
    const targetPatientId = typeof req.query.targetPatientId === 'string' && req.query.targetPatientId.trim()
        ? req.query.targetPatientId.trim()
        : undefined;
    const profile = await svc.getCaregiverProfile(req.params.id, req.user, targetPatientId);
    (0, response_1.ok)(res, { profile });
}
// ─── Family Profile ──────────────────────────────────────────────────────────
const UpsertFamilyProfileSchema = zod_1.z
    .object({
    relation_label: zod_1.z.string().trim().max(50).nullable().optional(),
    proximity: zod_1.z.string().trim().max(50).nullable().optional(),
    involvement_interests: zod_1.z.array(zod_1.z.string().trim().max(80)).optional(),
    avatar_url: zod_1.z.string().trim().nullable().optional(),
    notify_on_breach: zod_1.z.boolean().optional(),
    notify_on_missed_critical: zod_1.z.boolean().optional(),
    notify_on_sos: zod_1.z.boolean().optional(),
    notify_on_daily_digest: zod_1.z.boolean().optional(),
    digest_frequency: zod_1.z.string().trim().max(20).optional(),
    whatsapp_number: zod_1.z.string().trim().max(20).nullable().optional(),
})
    .passthrough();
async function upsertFamilyProfile(req, res) {
    if (req.user.role !== 'FAMILY')
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only family members can update family profiles', 403);
    const parsed = UpsertFamilyProfileSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
        const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid family profile payload';
        throw new AppError_1.AppError('VALIDATION_ERROR', message, 422);
    }
    const profile = await svc.upsertFamilyProfile(req.user.id, parsed.data);
    (0, response_1.ok)(res, { profile });
}
// ─── Account Deletion & Phone Change ─────────────────────────────────────────
async function deleteMe(req, res) {
    const result = await svc.deleteAccount(req.user.id);
    (0, response_1.ok)(res, result);
}
async function changePhone(req, res) {
    const { newPhone, newPhoneToken } = req.body;
    const user = await svc.changePhoneNumber(req.user.id, newPhone, newPhoneToken);
    (0, response_1.ok)(res, { success: true, user });
}
//# sourceMappingURL=users.controller.js.map