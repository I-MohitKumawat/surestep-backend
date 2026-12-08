import { Request, Response } from 'express';
import { ok } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';
import { PreferredLanguageSchema, resolveAppLocale } from '../../shared/constants/languages';
import {
  AVAILABILITY_STATUSES,
  TRANSPORTATION_MODES,
  normalizeTransportationMode,
} from '../../shared/constants/careTaxonomy';
import { assertValidTimezone } from '../marketplace/publicationSafety';
import * as svc from './users.service';
import { z } from 'zod';

const UpdateMeSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  preferred_language: PreferredLanguageSchema.optional(),
  app_locale: PreferredLanguageSchema.optional(),
  city: z.string().max(100).optional(),
  date_of_birth: z.string().optional(),
  gender: z.string().max(20).optional(),
  photo_url: z.string().optional(),
  suppress_early_routine_confirmation: z.boolean().optional(),
  suppressEarlyRoutineConfirmation: z.boolean().optional(),
});

const UpdateMyPreferencesSchema = z
  .object({
    suppress_early_routine_confirmation: z.boolean().optional(),
    suppressEarlyRoutineConfirmation: z.boolean().optional(),
  })
  .strict();

export async function getMe(req: Request, res: Response) {
  const result = await svc.getMe(req.user!.id);
  ok(res, result);
}

export async function updateMe(req: Request, res: Response) {
  const parsed = UpdateMeSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Validation failed';
    throw new AppError('VALIDATION_ERROR', message, 422);
  }
  const {
    suppressEarlyRoutineConfirmation,
    suppress_early_routine_confirmation,
    app_locale,
    ...rest
  } = parsed.data;
  const suppressEarly =
    suppress_early_routine_confirmation ?? suppressEarlyRoutineConfirmation;
  const user = await svc.updateMe(req.user!.id, {
    ...rest,
    ...(app_locale !== undefined ? { app_locale: resolveAppLocale(app_locale) } : {}),
    ...(suppressEarly !== undefined ? { suppress_early_routine_confirmation: suppressEarly } : {}),
  });
  ok(res, {
    user,
    preferences: {
      suppressEarlyRoutineConfirmation: Boolean(user.suppress_early_routine_confirmation),
      appLocale: user.app_locale ?? 'en',
    },
  });
}

export async function updateMyPreferences(req: Request, res: Response) {
  const parsed = UpdateMyPreferencesSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid preferences payload';
    throw new AppError('VALIDATION_ERROR', message, 422);
  }
  const suppressEarly =
    parsed.data.suppress_early_routine_confirmation ?? parsed.data.suppressEarlyRoutineConfirmation;
  if (suppressEarly === undefined) {
    throw new AppError('VALIDATION_ERROR', 'No user preference provided', 422);
  }
  const user = await svc.updateMe(req.user!.id, {
    suppress_early_routine_confirmation: suppressEarly,
  });
  ok(res, {
    preferences: {
      suppressEarlyRoutineConfirmation: Boolean(user.suppress_early_routine_confirmation),
    },
  });
}

// ─── Patient Profile ─────────────────────────────────────────────────────────

const PatientMedicationItemSchema = z.object({
  id: z.string().trim().min(1, 'Medication id cannot be empty').max(100).optional(),
  name: z.string().trim().min(1, 'Medication name is required').max(150),
  dosage: z.string().trim().max(100).optional(),
  times_of_day: z.array(z.string().trim().min(1, 'Medication timing cannot be empty').max(50)).optional(),
  timing: z.string().trim().min(1).max(50).optional(),
  frequency: z.string().trim().min(1).max(50).optional(),
  instructions: z.string().trim().max(500).nullable().optional(),
});

export const UpsertPatientProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    date_of_birth: z.string().nullable().optional(),
    gender: z.string().max(20).nullable().optional(),
    preferred_language: PreferredLanguageSchema.optional(),
    app_locale: PreferredLanguageSchema.optional(),
    additional_languages: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    additionalLanguages: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    city: z.string().max(100).nullable().optional(),
    location: z.string().max(100).nullable().optional(),
    emergency_contact_name: z.string().max(100).nullable().optional(),
    emergency_contact_phone: z.string().max(20).nullable().optional(),
    emergency_contact_relation: z.string().max(50).nullable().optional(),
    diagnosis: z.string().max(100).nullable().optional(),
    diagnosis_date: z.string().nullable().optional(),
    severity_level: z.string().max(30).nullable().optional(),
    living_arrangement: z.string().max(50).nullable().optional(),
    care_needs: z.array(z.string()).optional(),
    safety_concerns: z.array(z.string()).optional(),
    communication_preferences: z.array(z.string()).optional(),
    other_conditions: z.array(z.string()).optional(),
    onboarding_source: z.string().max(30).optional(),
    takes_medication: z.boolean().nullable().optional(),
    medications: z.array(PatientMedicationItemSchema).optional(),
    known_triggers: z.array(z.string()).optional(),
    comfort_items: z.array(z.string()).optional(),
    favourite_songs: z.array(z.any()).optional(),
    cognitive_baseline_date: z.string().nullable().optional(),
    nimhans_patient_id: z.string().max(50).nullable().optional(),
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

export async function upsertPatientProfile(req: Request, res: Response) {
  if (req.user!.role !== 'PATIENT') throw new AppError('ROLE_NOT_PERMITTED', 'Only patients can update patient profiles', 403);
  const parsed = UpsertPatientProfileSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid patient profile payload';
    throw new AppError('VALIDATION_ERROR', message, 422);
  }
  const profile = await svc.upsertPatientProfile(req.user!.id, parsed.data);
  ok(res, { profile });
}

const UpdatePatientCapabilitiesSchema = z
  .object({
    can_manage_own_routines: z.boolean().optional(),
    manageOwnRoutines: z.boolean().optional(),
    can_find_caregivers: z.boolean().optional(),
    findCaregivers: z.boolean().optional(),
    location_sharing_enabled: z.boolean().optional(),
    locationSharingEnabled: z.boolean().optional(),
  })
  .strict();

export async function updatePatientCapabilities(req: Request, res: Response) {
  if (req.user!.role !== 'PATIENT') {
    throw new AppError('ROLE_NOT_PERMITTED', 'Only patients may update their capability settings', 403);
  }
  const parsed = UpdatePatientCapabilitiesSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid capability update';
    throw new AppError('VALIDATION_ERROR', message, 422);
  }

  const canManageOwnRoutines =
    parsed.data.can_manage_own_routines ?? parsed.data.manageOwnRoutines;
  const canFindCaregivers =
    parsed.data.can_find_caregivers ?? parsed.data.findCaregivers;
  const locationSharingEnabled =
    parsed.data.location_sharing_enabled ?? parsed.data.locationSharingEnabled;

  if (
    canManageOwnRoutines === undefined &&
    canFindCaregivers === undefined &&
    locationSharingEnabled === undefined
  ) {
    throw new AppError('VALIDATION_ERROR', 'No capability setting provided', 422);
  }

  const capabilities = await svc.updatePatientCapabilities(req.user!.id, {
    can_manage_own_routines: canManageOwnRoutines,
    can_find_caregivers: canFindCaregivers,
    location_sharing_enabled: locationSharingEnabled,
  });
  ok(res, { capabilities });
}

export async function getPatientProfile(req: Request, res: Response) {
  const profile = await svc.getPatientProfile(req.params.id);
  ok(res, { profile });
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

const PositiveOptionalRateSchema = z
  .number({ message: 'Rate must be a finite number' })
  .finite('Rate must be a finite number')
  .gt(0, 'Rate must be greater than 0')
  .max(100000, 'Rate cannot exceed 100000 INR')
  .nullable()
  .optional();

const UpsertCaregiverProfileSchema = z
  .object({
    headline: z.string().trim().max(140, 'Headline cannot exceed 140 characters').nullable().optional(),
    professional_role: z.string().trim().max(50).nullable().optional(),
    professionalRole: z.string().trim().max(50).nullable().optional(),
    bio: z.string().trim().max(2000).nullable().optional(),
    aboutMe: z.string().trim().max(2000).nullable().optional(),
    years_of_experience: z.number().int().min(0).max(60).nullable().optional(),
    yearsExperience: z.number().int().min(0).max(60).nullable().optional(),
    dementia_experience_years: z.number().int().min(0).max(60).nullable().optional(),
    dementiaExperienceYears: z.number().int().min(0).max(60).nullable().optional(),
    has_dementia_training: z.boolean().nullable().optional(),
    hasDementiaTraining: z.boolean().nullable().optional(),
    care_capabilities: z.array(z.string()).max(20).optional(),
    careCapabilities: z.array(z.string()).max(20).optional(),
    specializations: z.array(z.string()).max(20).optional(),
    specs: z.array(z.string()).max(20).optional(),
    qualifications: z.array(z.any()).max(20).optional(),
    languages_spoken: z.array(z.string()).max(15).optional(),
    languagesSpoken: z.array(z.string()).max(15).optional(),
    app_locale: PreferredLanguageSchema.optional(),
    availability_types: z.array(z.string()).max(20).optional(),
    availabilityTypes: z.array(z.string()).max(20).optional(),
    service_city: z.string().trim().max(100).nullable().optional(),
    serviceCity: z.string().trim().max(100).nullable().optional(),
    service_radius_km: z.number().int().min(1).max(200).nullable().optional(),
    serviceRadiusKm: z.number().int().min(1).max(200).nullable().optional(),
    max_patients: z.number().int().min(1).max(20).nullable().optional(),
    maxPatients: z.number().int().min(1).max(20).nullable().optional(),
    hourly_rate: PositiveOptionalRateSchema,
    hourlyRate: PositiveOptionalRateSchema,
    daily_rate: PositiveOptionalRateSchema,
    dailyRate: PositiveOptionalRateSchema,
    transportation_mode: z.string().trim().max(40).nullable().optional(),
    transportationMode: z.string().trim().max(40).nullable().optional(),
    availability_status: z.enum(AVAILABILITY_STATUSES).nullable().optional(),
    availabilityStatus: z.enum(AVAILABILITY_STATUSES).nullable().optional(),
    schedule_timezone: z.string().trim().max(64).optional(),
    scheduleTimezone: z.string().trim().max(64).optional(),
    directory_visible_consent: z.boolean().optional(),
    directoryVisibleConsent: z.boolean().optional(),
    is_discoverable: z.boolean().nullable().optional(),
    isDiscoverable: z.boolean().nullable().optional(),
  })
  .passthrough()
  .superRefine((data, ctx) => {
    const yearsExp = data.years_of_experience ?? data.yearsExperience;
    const dementiaExp = data.dementia_experience_years ?? data.dementiaExperienceYears;
    if (yearsExp !== undefined && yearsExp !== null && dementiaExp !== undefined && dementiaExp !== null && dementiaExp > yearsExp) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dementia_experience_years'],
        message: 'Dementia experience cannot exceed total experience',
      });
    }
    const rawTransport = data.transportation_mode !== undefined ? data.transportation_mode : data.transportationMode;
    if (rawTransport !== undefined && rawTransport !== null) {
      const normalized = normalizeTransportationMode(rawTransport);
      if (normalized === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['transportation_mode'],
          message: `transportation_mode must be one of: ${TRANSPORTATION_MODES.join(', ')}`,
        });
      }
    }
    const tz = data.schedule_timezone ?? data.scheduleTimezone;
    if (tz !== undefined) {
      assertValidTimezone(tz);
    }
  });

const PatchCaregiverVisibilitySchema = z
  .object({
    directory_visible_consent: z.boolean().optional(),
    directoryVisibleConsent: z.boolean().optional(),
    availability_status: z.enum(AVAILABILITY_STATUSES).nullable().optional(),
    availabilityStatus: z.enum(AVAILABILITY_STATUSES).nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasConsent =
      data.directory_visible_consent !== undefined || data.directoryVisibleConsent !== undefined;
    const hasAvail =
      data.availability_status !== undefined || data.availabilityStatus !== undefined;
    if (!hasConsent && !hasAvail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At least one visibility or availabilityStatus setting must be provided',
      });
    }
  });

export async function getMyCaregiverProfile(req: Request, res: Response) {
  if (req.user!.role !== 'CAREGIVER') {
    throw new AppError('ROLE_NOT_PERMITTED', 'Only caregivers can access self caregiver profile', 403);
  }
  const result = await svc.getMyCaregiverProfile(req.user!.id);
  ok(res, result);
}

export async function upsertCaregiverProfile(req: Request, res: Response) {
  if (req.user!.role !== 'CAREGIVER') throw new AppError('ROLE_NOT_PERMITTED', 'Only caregivers can update caregiver profiles', 403);

  const rawBody = (req.body || {}) as Record<string, unknown>;
  const forbiddenKeys = FORBIDDEN_CAREGIVER_PROFILE_KEYS.filter((k) => rawBody[k] !== undefined);
  if (forbiddenKeys.length > 0) {
    throw new AppError(
      'INVALID_PROFILE_FIELDS',
      `Protected or retired fields cannot be set by caregiver clients: ${forbiddenKeys.join(', ')}`,
      422,
    );
  }

  const parsed = UpsertCaregiverProfileSchema.safeParse(rawBody);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid caregiver profile payload';
    throw new AppError('VALIDATION_ERROR', message, 422);
  }

  const profile = await svc.upsertCaregiverProfile(req.user!.id, parsed.data);
  ok(res, { profile });
}

export async function updateCaregiverVisibility(req: Request, res: Response) {
  if (req.user!.role !== 'CAREGIVER') {
    throw new AppError('ROLE_NOT_PERMITTED', 'Only caregivers can update visibility settings', 403);
  }
  const parsed = PatchCaregiverVisibilitySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid visibility update';
    throw new AppError('VALIDATION_ERROR', message, 422);
  }
  const result = await svc.updateCaregiverVisibility(req.user!.id, parsed.data);
  ok(res, result);
}

export async function getCaregiverProfile(req: Request, res: Response) {
  const targetPatientId =
    typeof req.query.targetPatientId === 'string' && req.query.targetPatientId.trim()
      ? req.query.targetPatientId.trim()
      : undefined;
  const profile = await svc.getCaregiverProfile(req.params.id, req.user, targetPatientId);
  ok(res, { profile });
}

// ─── Family Profile ──────────────────────────────────────────────────────────

const UpsertFamilyProfileSchema = z
  .object({
    relation_label: z.string().trim().max(50).nullable().optional(),
    proximity: z.string().trim().max(50).nullable().optional(),
    involvement_interests: z.array(z.string().trim().max(80)).optional(),
    avatar_url: z.string().trim().nullable().optional(),
    notify_on_breach: z.boolean().optional(),
    notify_on_missed_critical: z.boolean().optional(),
    notify_on_sos: z.boolean().optional(),
    notify_on_daily_digest: z.boolean().optional(),
    digest_frequency: z.string().trim().max(20).optional(),
    whatsapp_number: z.string().trim().max(20).nullable().optional(),
    app_locale: PreferredLanguageSchema.optional(),
  })
  .passthrough();

export async function upsertFamilyProfile(req: Request, res: Response) {
  if (req.user!.role !== 'FAMILY') throw new AppError('ROLE_NOT_PERMITTED', 'Only family members can update family profiles', 403);
  const parsed = UpsertFamilyProfileSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join(', ') || 'Invalid family profile payload';
    throw new AppError('VALIDATION_ERROR', message, 422);
  }
  const profile = await svc.upsertFamilyProfile(req.user!.id, parsed.data);
  ok(res, { profile });
}

// ─── Account Deletion & Phone Change ─────────────────────────────────────────

export async function deleteMe(req: Request, res: Response) {
  const result = await svc.deleteAccount(req.user!.id);
  ok(res, result);
}

export async function changePhone(req: Request, res: Response) {
  const { newPhone, newPhoneToken } = req.body;
  const user = await svc.changePhoneNumber(req.user!.id, newPhone, newPhoneToken);
  ok(res, { success: true, user });
}
