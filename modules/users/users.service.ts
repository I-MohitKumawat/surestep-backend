import pool from '../../db/config';
import { adminAuth } from '../../config/firebase';
import { AppError } from '../../shared/errors/AppError';
import { resolveAppLocale, resolvePreferredLanguage } from '../../shared/constants/languages';
import {
  CAPABILITY_ALIASES,
  SHIFT_ALIASES,
  SPECIALIZATION_ALIASES,
  normalizeRoleId,
  normalizeTransportationMode,
  normalizeWithAlias,
} from '../../shared/constants/careTaxonomy';
import {
  assertValidTimezone,
  scanPublicTextForViolations,
} from '../marketplace/publicationSafety';
import {
  evaluateCaregiverProfileReadiness,
  getCaregiverAvailability,
  listMyServices,
  mapSelfCaregiverUserRow,
  sanitizeQualificationsSelfReported,
} from '../marketplace/servicesAndAvailability.service';
import { isDevAuthBypassAllowed } from '../../shared/utils/devAuth';
import {
  disconnectUserSockets,
  syncCircleSocketRooms,
} from '../../shared/realtime/socketRooms';
import { User, UserMeResult, UserRole } from '../../shared/types';

// ─── Users ───────────────────────────────────────────────────────────────────

export async function getMe(userId: string): Promise<UserMeResult> {
  const result = await pool.query(
    'SELECT * FROM users WHERE id = $1 AND is_active = TRUE AND deleted_at IS NULL',
    [userId],
  );
  if (!result.rows[0]) throw new AppError('NOT_FOUND', 'User not found', 404);
  const user = result.rows[0] as User;

  let hasPatientProfile = false;
  let patientOnboardingSource: string | null = null;
  let patientCareMode: 'SELF' | 'ASSISTED' | null = null;
  let canManageOwnRoutines: boolean | null = null;
  let canFindCaregivers: boolean | null = null;
  let locationSharingEnabled: boolean | null = null;
  let hasActiveCareCircle = false;
  let hasCaregiverProfile = false;
  let hasFamilyProfile = false;
  let profileSubmitted = Boolean((user as any).onboarding_complete);
  let relationships: any[] = [];

  try {
    // Check which profile rows exist and whether role-specific onboarding details were submitted
    const profileCheck = await pool.query(
      `SELECT 
         EXISTS(SELECT 1 FROM patient_profiles WHERE user_id = $1) AS has_patient_profile,
         (pp.living_arrangement IS NOT NULL OR pp.severity_level IS NOT NULL) AS patient_profile_submitted,
         pp.onboarding_source AS patient_onboarding_source,
         pp.care_mode AS patient_care_mode,
         pp.can_manage_own_routines AS can_manage_own_routines,
         pp.can_find_caregivers AS can_find_caregivers,
         pp.location_sharing_enabled AS location_sharing_enabled,
         EXISTS(
           SELECT 1 FROM patient_circle_associations pca
           JOIN care_circles c ON pca.circle_id = c.id
           WHERE pca.patient_id = $1 AND c.terminated_at IS NULL
         ) AS has_active_care_circle,
         EXISTS(SELECT 1 FROM caregiver_profiles WHERE user_id = $1) AS has_caregiver_profile,
         (cp.professional_role IS NOT NULL) AS caregiver_profile_submitted,
         EXISTS(SELECT 1 FROM family_profiles WHERE user_id = $1) AS has_family_profile,
         (fp.relation_label IS NOT NULL OR fp.proximity IS NOT NULL) AS family_profile_submitted
       FROM (SELECT $1::uuid AS uid) base
       LEFT JOIN patient_profiles pp ON pp.user_id = base.uid
       LEFT JOIN caregiver_profiles cp ON cp.user_id = base.uid
       LEFT JOIN family_profiles fp ON fp.user_id = base.uid`,
      [userId],
    );
    const pr = profileCheck.rows[0];
    hasPatientProfile = Boolean(pr?.has_patient_profile);
    patientOnboardingSource = pr?.patient_onboarding_source || null;
    hasActiveCareCircle = Boolean(pr?.has_active_care_circle);
    if (hasPatientProfile) {
      patientCareMode =
        pr?.patient_care_mode === 'ASSISTED' || pr?.patient_care_mode === 'SELF'
          ? pr.patient_care_mode
          : (patientOnboardingSource === 'FAMILY' || hasActiveCareCircle ? 'ASSISTED' : 'SELF');
      canManageOwnRoutines =
        pr?.can_manage_own_routines !== undefined && pr?.can_manage_own_routines !== null
          ? Boolean(pr.can_manage_own_routines)
          : patientOnboardingSource !== 'FAMILY';
      canFindCaregivers =
        pr?.can_find_caregivers !== undefined && pr?.can_find_caregivers !== null
          ? Boolean(pr.can_find_caregivers)
          : patientOnboardingSource !== 'FAMILY';
      locationSharingEnabled =
        pr?.location_sharing_enabled !== undefined && pr?.location_sharing_enabled !== null
          ? Boolean(pr.location_sharing_enabled)
          : true;
    }
    hasCaregiverProfile = Boolean(pr?.has_caregiver_profile);
    hasFamilyProfile = Boolean(pr?.has_family_profile);
    profileSubmitted =
      Boolean((user as any).onboarding_complete) ||
      Boolean(pr?.patient_profile_submitted) ||
      Boolean(pr?.caregiver_profile_submitted) ||
      Boolean(pr?.family_profile_submitted);
  } catch (err) {
    console.error('[getMe] Error checking profiles:', err);
  }

  try {
    // Check active canonical relationships
    const relResult = await pool.query(
      `SELECT 
         pa.id,
         pa.patient_id as patient_user_id,
         cr.caregiver_id as related_user_id,
         'CAREGIVER' as relationship_type,
         cr.status,
         pu.name AS patient_name,
         cu.name AS related_name
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN users pu ON pu.id = pa.patient_id
       JOIN users cu ON cu.id = cr.caregiver_id
       WHERE (pa.patient_id = $1 OR cr.caregiver_id = $1)
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
       UNION
       SELECT 
         ccm.id,
         pca.patient_id as patient_user_id,
         ccm.user_id as related_user_id,
         COALESCE(ccm.role_in_circle, 'Circle Member') as relationship_type,
         'ACTIVE' as status,
         pu.name AS patient_name,
         mu.name AS related_name
       FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       JOIN care_circle_members ccm ON ccm.circle_id = c.id
       JOIN users pu ON pu.id = pca.patient_id
       JOIN users mu ON mu.id = ccm.user_id
       WHERE (pca.patient_id = $1 OR ccm.user_id = $1)
         AND c.terminated_at IS NULL
       UNION
       SELECT 
         c.id,
         pca.patient_id as patient_user_id,
         c.owner_id as related_user_id,
         'Owner' as relationship_type,
         'ACTIVE' as status,
         pu.name AS patient_name,
         ou.name AS related_name
       FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       JOIN users pu ON pu.id = pca.patient_id
       JOIN users ou ON ou.id = c.owner_id
       WHERE (pca.patient_id = $1 OR c.owner_id = $1)
         AND c.terminated_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM care_circle_members ccm2
           WHERE ccm2.circle_id = c.id AND ccm2.user_id = c.owner_id
         )`,
      [userId],
    );
    const seenRels = new Set<string>();
    relationships = (relResult.rows || []).filter((r: any) => {
      const key = `${r.patient_user_id}:${r.related_user_id}:${String(r.relationship_type || '').toUpperCase()}`;
      if (seenRels.has(key)) return false;
      seenRels.add(key);
      return true;
    });
  } catch (err) {
    console.error('[getMe] Error checking canonical relationships:', err);
  }

  // Resolve active domain role based on verified domain context (fail closed for unknown roles)
  let activeRole: UserRole | 'NEW_USER' = 'NEW_USER';
  if (hasPatientProfile) {
    activeRole = 'PATIENT';
  } else if (hasCaregiverProfile || relationships.some((r: any) => r.related_user_id === userId && r.relationship_type === 'CAREGIVER')) {
    activeRole = 'CAREGIVER';
  } else if (hasFamilyProfile || relationships.some((r: any) => r.related_user_id === userId && ['FAMILY_CLOSE', 'FAMILY_EXTENDED', 'GUARDIAN'].includes(r.relationship_type))) {
    activeRole = 'FAMILY';
  } else if (user.role === 'PATIENT' || user.role === 'CAREGIVER' || user.role === 'FAMILY') {
    activeRole = user.role;
  }

  return {
    user: {
      ...user,
      preferred_language: resolvePreferredLanguage(user.preferred_language),
      app_locale: resolveAppLocale((user as any).app_locale),
    },
    activeRole,
    careContext: {
      relationships,
      profiles: {
        hasPatientProfile,
        hasCaregiverProfile,
        hasFamilyProfile,
        patientOnboardingSource,
        patientCareMode,
        canManageOwnRoutines,
        canFindCaregivers,
        locationSharingEnabled,
        hasActiveCareCircle,
        profileSubmitted,
      },
      preferences: {
        suppressEarlyRoutineConfirmation: Boolean((user as any).suppress_early_routine_confirmation),
        appLocale: resolveAppLocale((user as any).app_locale),
      },
    },
  };
}

export async function updateMe(
  userId: string,
  data: {
    name?: string;
    preferred_language?: string;
    app_locale?: string;
    city?: string;
    date_of_birth?: string;
    gender?: string;
    photo_url?: string;
    suppress_early_routine_confirmation?: boolean;
  },
): Promise<User> {
  const fields: string[] = [];
  const values: any[] = [];
  let i = 1;

  if (data.name !== undefined)               { fields.push(`name = $${i++}`);               values.push(data.name); }
  if (data.preferred_language !== undefined) { fields.push(`preferred_language = $${i++}`); values.push(data.preferred_language); }
  if (data.app_locale !== undefined)         { fields.push(`app_locale = $${i++}`);         values.push(resolveAppLocale(data.app_locale)); }
  if (data.city !== undefined)               { fields.push(`city = $${i++}`);               values.push(data.city); }
  if (data.date_of_birth !== undefined)      { fields.push(`date_of_birth = $${i++}`);      values.push(data.date_of_birth); }
  if (data.gender !== undefined)             { fields.push(`gender = $${i++}`);             values.push(data.gender); }
  if (data.photo_url !== undefined)          { fields.push(`photo_url = $${i++}`);          values.push(data.photo_url); }
  if (data.suppress_early_routine_confirmation !== undefined) {
    fields.push(`suppress_early_routine_confirmation = $${i++}`);
    values.push(Boolean(data.suppress_early_routine_confirmation));
  }

  if (fields.length === 0) throw new AppError('VALIDATION_ERROR', 'No fields to update', 422);

  fields.push(`updated_at = NOW()`);
  values.push(userId);

  const result = await pool.query(
    `UPDATE users SET ${fields.join(', ')} WHERE id = $${i} RETURNING *`,
    values,
  );
  if (data.photo_url !== undefined) {
    await pool.query(
      `UPDATE family_profiles SET avatar_url = $1, updated_at = NOW() WHERE user_id = $2`,
      [data.photo_url, userId],
    );
  }
  const updatedUser = result.rows[0] as User;
  return {
    ...updatedUser,
    preferred_language: resolvePreferredLanguage(updatedUser.preferred_language),
    app_locale: resolveAppLocale((updatedUser as any).app_locale),
  };
}

// ─── Patient Profile ─────────────────────────────────────────────────────────

export async function upsertPatientProfile(userId: string, data: any) {
  const normalizeOptionalText = (val: any): string | null | undefined => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = String(val).trim();
    return trimmed === '' ? null : trimmed;
  };

  const cleanDob = normalizeOptionalText(data.date_of_birth);
  if (cleanDob !== undefined && cleanDob !== null) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(cleanDob) ||
      Number.isNaN(Date.parse(cleanDob)) ||
      new Date(cleanDob).toISOString().slice(0, 10) !== cleanDob ||
      new Date(cleanDob) > new Date()
    ) {
      throw new AppError('VALIDATION_ERROR', 'date_of_birth must be a valid past YYYY-MM-DD date', 422);
    }
  }

  const cleanEmergName = normalizeOptionalText(data.emergency_contact_name);
  const cleanEmergPhone = normalizeOptionalText(data.emergency_contact_phone);
  if (cleanEmergPhone !== undefined && cleanEmergPhone !== null) {
    const digits = cleanEmergPhone.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      throw new AppError('VALIDATION_ERROR', 'Emergency contact phone number must contain 7 to 15 digits', 422);
    }
  }
  const cleanEmergRel = normalizeOptionalText(data.emergency_contact_relation);
  const cleanCity =
    data.city !== undefined
      ? normalizeOptionalText(data.city)
      : normalizeOptionalText(data.location);
  const cleanGender = normalizeOptionalText(data.gender);
  const cleanLiving = normalizeOptionalText(data.living_arrangement);

  // If user personal identity fields are provided, update the users table
  const userUpdates: string[] = [];
  const userParams: any[] = [];
  let pIdx = 1;
  if (data.name !== undefined) { userUpdates.push(`name = $${pIdx++}`); userParams.push(String(data.name).trim()); }
  if (cleanDob !== undefined) { userUpdates.push(`date_of_birth = $${pIdx++}`); userParams.push(cleanDob); }
  if (cleanGender !== undefined) { userUpdates.push(`gender = $${pIdx++}`); userParams.push(cleanGender); }
  if (data.preferred_language !== undefined) { userUpdates.push(`preferred_language = $${pIdx++}`); userParams.push(data.preferred_language); }
  if (data.app_locale !== undefined) { userUpdates.push(`app_locale = $${pIdx++}`); userParams.push(resolveAppLocale(data.app_locale)); }
  if (data.photo_url !== undefined) { userUpdates.push(`photo_url = $${pIdx++}`); userParams.push(normalizeOptionalText(data.photo_url)); }
  if (cleanCity !== undefined) {
    userUpdates.push(`city = $${pIdx++}`);
    userParams.push(cleanCity);
  }

  if (userUpdates.length > 0) {
    userParams.push(userId);
    await pool.query(
      `UPDATE users SET ${userUpdates.join(', ')}, updated_at = NOW() WHERE id = $${pIdx}`,
      userParams,
    );
  }

  const existingRes = await pool.query('SELECT * FROM patient_profiles WHERE user_id = $1', [userId]);
  const existing = existingRes.rows[0];

  const emergName = cleanEmergName !== undefined ? cleanEmergName : (existing?.emergency_contact_name ?? null);
  const emergPhone = cleanEmergPhone !== undefined ? cleanEmergPhone : (existing?.emergency_contact_phone ?? null);
  const emergRel = cleanEmergRel !== undefined ? cleanEmergRel : (existing?.emergency_contact_relation ?? null);
  const emergClearedOrChanged =
    cleanEmergPhone !== undefined && cleanEmergPhone !== (existing?.emergency_contact_phone ?? null);
  const emergUserId = emergClearedOrChanged ? null : (existing?.emergency_contact_user_id ?? null);
  const emergStatus = emergClearedOrChanged ? 'UNLINKED' : (existing?.emergency_contact_status ?? 'UNLINKED');

  const diagnosis = data.diagnosis !== undefined ? data.diagnosis : (existing?.diagnosis ?? null);
  const diagnosisDate = data.diagnosis_date !== undefined ? data.diagnosis_date : (existing?.diagnosis_date ?? null);
  const severityLevel = data.severity_level !== undefined ? data.severity_level : (existing?.severity_level ?? null);
  const livingArrangement = cleanLiving !== undefined ? cleanLiving : (existing?.living_arrangement ?? null);
  const careNeeds = data.care_needs !== undefined ? data.care_needs : (existing?.care_needs ?? []);
  const safetyConcerns = data.safety_concerns !== undefined ? data.safety_concerns : (existing?.safety_concerns ?? []);
  const commPrefs = data.communication_preferences !== undefined ? data.communication_preferences : (existing?.communication_preferences ?? []);
  const rawAdditionalLangs = data.additional_languages ?? data.additionalLanguages;
  const additionalLangs = rawAdditionalLangs !== undefined
    ? Array.from(new Set((Array.isArray(rawAdditionalLangs) ? rawAdditionalLangs : []).map((v: any) => String(v || '').trim()).filter(Boolean)))
    : (existing?.additional_languages ?? []);
  const otherConds = data.other_conditions !== undefined ? data.other_conditions : (existing?.other_conditions ?? []);
  const onboardingSource = existing?.onboarding_source ?? (data.onboarding_source || 'SELF');
  const careMode = existing?.care_mode ?? (onboardingSource === 'FAMILY' ? 'ASSISTED' : 'SELF');
  const canManageOwnRoutines =
    existing?.can_manage_own_routines !== undefined && existing?.can_manage_own_routines !== null
      ? Boolean(existing.can_manage_own_routines)
      : onboardingSource !== 'FAMILY';
  const canFindCaregivers =
    existing?.can_find_caregivers !== undefined && existing?.can_find_caregivers !== null
      ? Boolean(existing.can_find_caregivers)
      : onboardingSource !== 'FAMILY';
  const locationSharingEnabled =
    existing?.location_sharing_enabled !== undefined && existing?.location_sharing_enabled !== null
      ? Boolean(existing.location_sharing_enabled)
      : true;
  const existingTakesMedication: boolean | null =
    existing?.takes_medication !== undefined ? existing.takes_medication : null;
  const takesMedication: boolean | null =
    data.takes_medication !== undefined ? data.takes_medication : existingTakesMedication;

  if (
    takesMedication === false &&
    data.medications !== undefined &&
    Array.isArray(data.medications) &&
    data.medications.length > 0
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      'medications must be empty when takes_medication is false',
      422,
    );
  }

  // Distinguish omitted `medications` (preserves existing records/schedules)
  // from an intentionally submitted `[]` or non-empty medication array.
  const medications = data.medications !== undefined 
    ? JSON.stringify(data.medications) 
    : (existing?.medications ? (typeof existing.medications === 'string' ? existing.medications : JSON.stringify(existing.medications)) : '[]');
  const knownTriggers = data.known_triggers !== undefined ? data.known_triggers : (existing?.known_triggers ?? []);
  const comfortItems = data.comfort_items !== undefined ? data.comfort_items : (existing?.comfort_items ?? []);
  const favouriteSongs = data.favourite_songs !== undefined 
    ? JSON.stringify(data.favourite_songs) 
    : (existing?.favourite_songs ? (typeof existing.favourite_songs === 'string' ? existing.favourite_songs : JSON.stringify(existing.favourite_songs)) : '[]');
  const cogDate = data.cognitive_baseline_date !== undefined ? data.cognitive_baseline_date : (existing?.cognitive_baseline_date ?? null);
  const nimhansId = data.nimhans_patient_id !== undefined ? data.nimhans_patient_id : (existing?.nimhans_patient_id ?? null);

  await pool.query(
    `INSERT INTO patient_profiles (
       user_id,
       emergency_contact_name,
       emergency_contact_phone,
       emergency_contact_relation,
       emergency_contact_user_id,
       emergency_contact_status,
       diagnosis,
       diagnosis_date,
       severity_level,
       living_arrangement,
       care_needs,
       safety_concerns,
       communication_preferences,
       additional_languages,
       other_conditions,
       onboarding_source,
       takes_medication,
       medications,
       known_triggers,
       comfort_items,
       favourite_songs,
       cognitive_baseline_date,
       nimhans_patient_id,
       care_mode,
       can_manage_own_routines,
       can_find_caregivers,
       location_sharing_enabled
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
       $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27
     )
     ON CONFLICT (user_id) DO UPDATE SET
       emergency_contact_name     = EXCLUDED.emergency_contact_name,
       emergency_contact_phone    = EXCLUDED.emergency_contact_phone,
       emergency_contact_relation = EXCLUDED.emergency_contact_relation,
       emergency_contact_user_id  = EXCLUDED.emergency_contact_user_id,
       emergency_contact_status   = EXCLUDED.emergency_contact_status,
       diagnosis                  = EXCLUDED.diagnosis,
       diagnosis_date             = EXCLUDED.diagnosis_date,
       severity_level             = EXCLUDED.severity_level,
       living_arrangement         = EXCLUDED.living_arrangement,
       care_needs                 = EXCLUDED.care_needs,
       safety_concerns            = EXCLUDED.safety_concerns,
       communication_preferences  = EXCLUDED.communication_preferences,
       additional_languages       = EXCLUDED.additional_languages,
       other_conditions           = EXCLUDED.other_conditions,
       onboarding_source          = patient_profiles.onboarding_source,
       takes_medication           = EXCLUDED.takes_medication,
       medications                = EXCLUDED.medications,
       known_triggers             = EXCLUDED.known_triggers,
       comfort_items              = EXCLUDED.comfort_items,
       favourite_songs            = EXCLUDED.favourite_songs,
       cognitive_baseline_date    = EXCLUDED.cognitive_baseline_date,
       nimhans_patient_id         = EXCLUDED.nimhans_patient_id,
       updated_at                 = NOW()
     RETURNING *`,
    [
      userId,
      emergName,
      emergPhone,
      emergRel,
      emergUserId,
      emergStatus,
      diagnosis,
      diagnosisDate,
      severityLevel,
      livingArrangement,
      careNeeds,
      safetyConcerns,
      commPrefs,
      additionalLangs,
      otherConds,
      onboardingSource,
      takesMedication,
      medications,
      knownTriggers,
      comfortItems,
      favouriteSongs,
      cogDate,
      nimhansId,
      careMode,
      canManageOwnRoutines,
      canFindCaregivers,
      locationSharingEnabled,
    ],
  );

  const fullProfile = await getPatientProfile(userId);

  // Validate the 12 required fields before marking onboarding complete per Workflow 02 §2
  const isFieldValid = (val: any) => {
    if (val === null || val === undefined) return false;
    if (typeof val === 'string') return val.trim().length > 0;
    if (Array.isArray(val)) return val.length > 0;
    return true;
  };

  const hasName = isFieldValid(fullProfile.name);
  const hasDob = isFieldValid(fullProfile.date_of_birth);
  const hasGender = isFieldValid(fullProfile.gender);
  const hasLang = isFieldValid(fullProfile.preferred_language);
  const hasLocation = isFieldValid(fullProfile.city);
  const hasLiving = isFieldValid(fullProfile.living_arrangement);
  const hasSeverity = isFieldValid(fullProfile.severity_level);
  const hasCareNeeds = isFieldValid(fullProfile.care_needs);
  const hasSafety = isFieldValid(fullProfile.safety_concerns);

  const isComplete =
    hasName && hasDob && hasGender && hasLang && hasLocation &&
    hasLiving && hasSeverity && hasCareNeeds && hasSafety;

  if (isComplete) {
    await pool.query(
      `UPDATE users SET onboarding_complete = TRUE, updated_at = NOW() WHERE id = $1`,
      [userId],
    );
  }

  return {
    ...fullProfile,
    onboarding_complete: isComplete,
  };
}

export async function getPatientProfile(patientId: string) {
  const result = await pool.query(
    `SELECT pp.*, u.name, u.phone, u.photo_url, u.city, u.preferred_language, u.app_locale, u.date_of_birth, u.gender
     FROM users u
     LEFT JOIN patient_profiles pp ON pp.user_id = u.id
     WHERE u.id = $1`,
    [patientId],
  );
  if (!result.rows[0]) throw new AppError('NOT_FOUND', 'Patient user not found', 404);
  const row = result.rows[0];
  const formatPgDate = (val: unknown): string | null => {
    if (!val) return null;
    if (val instanceof Date) {
      if (Number.isNaN(val.getTime())) return null;
      const yyyy = val.getFullYear();
      const mm = String(val.getMonth() + 1).padStart(2, '0');
      const dd = String(val.getDate()).padStart(2, '0');
      return `${yyyy}-${mm}-${dd}`;
    }
    const s = String(val).trim();
    if (!s) return null;
    const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
    return isoMatch ? isoMatch[1] : s;
  };
  return {
    user_id: patientId,
    name: row.name || '',
    phone: row.phone || null,
    photo_url: row.photo_url || null,
    city: row.city || '',
    preferred_language: resolvePreferredLanguage(row.preferred_language),
    app_locale: resolveAppLocale(row.app_locale),
    additional_languages: Array.isArray(row.additional_languages) ? row.additional_languages : [],
    date_of_birth: formatPgDate(row.date_of_birth),
    gender: row.gender || '',
    emergency_contact_name: row.emergency_contact_name || '',
    emergency_contact_phone: row.emergency_contact_phone || '',
    emergency_contact_relation: row.emergency_contact_relation || '',
    diagnosis: row.diagnosis || '',
    diagnosis_date: formatPgDate(row.diagnosis_date),
    severity_level: row.severity_level || '',
    living_arrangement: row.living_arrangement || '',
    care_needs: row.care_needs || [],
    safety_concerns: row.safety_concerns || [],
    communication_preferences: row.communication_preferences || [],
    other_conditions: row.other_conditions || [],
    onboarding_source: row.onboarding_source || 'SELF',
    care_mode:
      row.care_mode === 'ASSISTED' || row.care_mode === 'SELF'
        ? row.care_mode
        : (row.onboarding_source === 'FAMILY' ? 'ASSISTED' : 'SELF'),
    can_manage_own_routines:
      row.can_manage_own_routines !== undefined && row.can_manage_own_routines !== null
        ? Boolean(row.can_manage_own_routines)
        : row.onboarding_source !== 'FAMILY',
    can_find_caregivers:
      row.can_find_caregivers !== undefined && row.can_find_caregivers !== null
        ? Boolean(row.can_find_caregivers)
        : row.onboarding_source !== 'FAMILY',
    location_sharing_enabled:
      row.location_sharing_enabled !== undefined && row.location_sharing_enabled !== null
        ? Boolean(row.location_sharing_enabled)
        : true,
    takes_medication: row.takes_medication ?? null,
    medications: typeof row.medications === 'string' ? JSON.parse(row.medications) : (row.medications || []),
    known_triggers: row.known_triggers || [],
    comfort_items: row.comfort_items || [],
    favourite_songs: typeof row.favourite_songs === 'string' ? JSON.parse(row.favourite_songs) : (row.favourite_songs || []),
    cognitive_baseline_date: row.cognitive_baseline_date || null,
    nimhans_patient_id: row.nimhans_patient_id || null,
    updated_at: row.updated_at || new Date().toISOString(),
  };
}

export async function updatePatientCapabilities(
  userId: string,
  dto: {
    can_manage_own_routines?: boolean;
    can_find_caregivers?: boolean;
    location_sharing_enabled?: boolean;
  },
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const profRes = await client.query(
      `SELECT pp.*, EXISTS(
         SELECT 1 FROM patient_circle_associations pca
         JOIN care_circles c ON pca.circle_id = c.id
         WHERE pca.patient_id = $1 AND c.terminated_at IS NULL
       ) AS has_active_circle
       FROM patient_profiles pp
       WHERE pp.user_id = $1
       FOR UPDATE`,
      [userId],
    );
    const prof = profRes.rows[0];
    if (!prof) {
      throw new AppError('NOT_FOUND', 'Patient profile not found', 404);
    }

    const provenance = prof.onboarding_source || 'SELF';
    const requestingRoutineChange = dto.can_manage_own_routines !== undefined;
    const requestingDiscoveryChange = dto.can_find_caregivers !== undefined;
    const isAssistedOrInCircle =
      provenance === 'FAMILY' ||
      prof.care_mode === 'ASSISTED' ||
      Boolean(prof.has_active_circle);

    // Protect assisted accounts & patients participating in an active Care Circle:
    // routine management and caregiver discovery capabilities must go through the agreed
    // Care Circle capability change workflow, while location_sharing_enabled remains patient-controlled.
    if (isAssistedOrInCircle && (requestingRoutineChange || requestingDiscoveryChange)) {
      throw new AppError(
        'ASSISTED_CAPABILITY_REQUIRES_CARE_CIRCLE_APPROVAL',
        'Routine management and caregiver discovery preferences for assisted or Care Circle patients require agreed Care Circle approval.',
        403,
      );
    }

    const currentManage =
      prof.can_manage_own_routines !== undefined && prof.can_manage_own_routines !== null
        ? Boolean(prof.can_manage_own_routines)
        : provenance !== 'FAMILY';
    const currentFind =
      prof.can_find_caregivers !== undefined && prof.can_find_caregivers !== null
        ? Boolean(prof.can_find_caregivers)
        : provenance !== 'FAMILY';
    const currentLocationSharing =
      prof.location_sharing_enabled !== undefined && prof.location_sharing_enabled !== null
        ? Boolean(prof.location_sharing_enabled)
        : true;

    const nextManage =
      dto.can_manage_own_routines !== undefined ? dto.can_manage_own_routines : currentManage;
    const nextFind =
      dto.can_find_caregivers !== undefined ? dto.can_find_caregivers : currentFind;
    const nextLocationSharing =
      dto.location_sharing_enabled !== undefined ? dto.location_sharing_enabled : currentLocationSharing;

    const careMode =
      prof.care_mode === 'ASSISTED' || prof.care_mode === 'SELF'
        ? prof.care_mode
        : (prof.has_active_circle || provenance === 'FAMILY' ? 'ASSISTED' : 'SELF');

    await client.query(
      `UPDATE patient_profiles
       SET can_manage_own_routines = $2,
           can_find_caregivers = $3,
           location_sharing_enabled = $4,
           updated_at = NOW()
       WHERE user_id = $1`,
      [userId, nextManage, nextFind, nextLocationSharing],
    );

    const activeCircleRes = await client.query(
      `SELECT pca.circle_id FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       WHERE pca.patient_id = $1 AND c.terminated_at IS NULL
       LIMIT 1`,
      [userId],
    );
    const activeCircleId = activeCircleRes.rows[0]?.circle_id ?? null;

    await client.query(
      `INSERT INTO patient_capability_audit_logs (
         patient_id, changed_by, source, circle_id,
         care_mode, can_manage_own_routines, can_find_caregivers, location_sharing_enabled
       )
       VALUES ($1, $1, 'PATIENT_SETTINGS_UPDATE', $2, $3, $4, $5, $6)`,
      [userId, activeCircleId, careMode, nextManage, nextFind, nextLocationSharing],
    );

    await client.query('COMMIT');

    const updated = {
      care_mode: careMode,
      can_manage_own_routines: nextManage,
      can_find_caregivers: nextFind,
      location_sharing_enabled: nextLocationSharing,
      onboarding_source: provenance,
    };

    try {
      const { io } = await import('../../server');
      const capPayload = {
        patientId: userId,
        patient_id: userId,
        circleId: activeCircleId,
        careMode,
        canManageOwnRoutines: nextManage,
        canFindCaregivers: nextFind,
        locationSharingEnabled: nextLocationSharing,
      };
      io.to(`user:${userId}`).emit('patient:capabilities_updated', capPayload);
      io.to(`patient:${userId}`).emit('patient:capabilities_updated', capPayload);

      if (dto.location_sharing_enabled !== undefined) {
        io.to(`patient:${userId}`).emit('state:change', {
          patient_id: userId,
          location_sharing_enabled: nextLocationSharing,
          location_access_allowed: nextLocationSharing,
          ...(nextLocationSharing
            ? {}
            : {
                location_state: 'NO_SIGNAL',
                location_freshness: 'DISABLED',
                freshness_tier: 'UNAVAILABLE',
                last_known_lat: null,
                last_known_lng: null,
                last_known_zone_id: null,
                current_zone_name: null,
                last_ping_at: null,
              }),
          computed_at: new Date().toISOString(),
        });
      }
    } catch (_) {}

    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ─── Caregiver Profile ───────────────────────────────────────────────────────

export async function getMyCaregiverProfile(userId: string) {
  const result = await pool.query(
    `SELECT cp.*, u.id AS user_id, u.name, u.photo_url, u.city, u.preferred_language, u.app_locale,
            u.is_active, u.deleted_at
     FROM users u
     LEFT JOIN caregiver_profiles cp ON cp.user_id = u.id
     WHERE u.id = $1 AND u.role = 'CAREGIVER' AND u.is_active = TRUE AND u.deleted_at IS NULL`,
    [userId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 'Caregiver account not found', 404);
  }

  const [services, availability] = await Promise.all([
    listMyServices(userId, false),
    getCaregiverAvailability(userId),
  ]);

  const publishedServicesCount = services.filter((s) => s.isPublished).length;
  const readiness = evaluateCaregiverProfileReadiness(row, row, publishedServicesCount);
  const profile = mapSelfCaregiverUserRow(row);

  return {
    profile,
    services,
    availability,
    availabilitySlots: availability.slots,
    readiness,
  };
}

export async function upsertCaregiverProfile(userId: string, data: any) {
  const headlineProvided = data.headline !== undefined;
  const rawHeadline = data.headline !== undefined ? (data.headline ? String(data.headline).trim() : null) : undefined;
  if (rawHeadline) {
    scanPublicTextForViolations(rawHeadline, 'headline', 'PROFILE');
  }

  const rawBio = data.bio !== undefined ? data.bio : data.aboutMe;
  const bioProvided = rawBio !== undefined;
  const cleanBio = rawBio !== undefined ? (rawBio ? String(rawBio).trim() : null) : undefined;
  if (cleanBio) {
    scanPublicTextForViolations(cleanBio, 'bio', 'PROFILE');
  }

  const rawTransport =
    data.transportation_mode !== undefined ? data.transportation_mode : data.transportationMode;
  const transportProvided = rawTransport !== undefined;
  const normalizedTransport =
    rawTransport !== undefined ? (normalizeTransportationMode(rawTransport) ?? null) : undefined;

  const rawAvailStatus =
    data.availability_status !== undefined ? data.availability_status : data.availabilityStatus;
  const availStatusProvided = rawAvailStatus !== undefined;

  const rawTz = data.schedule_timezone ?? data.scheduleTimezone;
  const tzProvided = rawTz !== undefined;
  const scheduleTimezone = tzProvided ? assertValidTimezone(String(rawTz)) : undefined;

  const consentRaw =
    data.directory_visible_consent !== undefined
      ? data.directory_visible_consent
      : data.directoryVisibleConsent;
  const consentProvided = consentRaw !== undefined;
  const nextConsent = consentProvided ? Boolean(consentRaw) : undefined;

  // Legacy is_discoverable may still be sent by older onboarding clients; never elevate
  // directory_visible_consent from is_discoverable.
  const requestedDiscoverable = data.is_discoverable ?? data.isDiscoverable;
  const normalizedDiscoverable =
    requestedDiscoverable === undefined || requestedDiscoverable === null
      ? null
      : Boolean(requestedDiscoverable);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userRes = await client.query(
      `SELECT u.id, u.name, u.city, u.photo_url, u.preferred_language, u.is_active, u.deleted_at, cp.*
       FROM users u
       LEFT JOIN caregiver_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'CAREGIVER' AND u.is_active = TRUE AND u.deleted_at IS NULL
       FOR UPDATE OF u`,
      [userId],
    );
    const existing = userRes.rows[0];
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Caregiver account not found', 404);
    }

    const yearsExp =
      data.years_of_experience ?? data.yearsExperience ?? existing.years_of_experience ?? 0;
    const dementiaExp =
      data.dementia_experience_years ??
      data.dementiaExperienceYears ??
      existing.dementia_experience_years ??
      0;
    if (dementiaExp > yearsExp) {
      throw new AppError('VALIDATION_ERROR', 'Dementia experience cannot exceed total experience', 422);
    }

    const nextRole =
      data.professional_role !== undefined || data.professionalRole !== undefined
        ? normalizeRoleId(data.professional_role ?? data.professionalRole ?? null)
        : existing.professional_role ?? null;
    const nextSpecs =
      data.specializations !== undefined || data.specs !== undefined
        ? normalizeWithAlias(data.specializations ?? data.specs ?? [], SPECIALIZATION_ALIASES)
        : existing.specializations ?? [];
    const nextLangs =
      data.languages_spoken !== undefined || data.languagesSpoken !== undefined
        ? (data.languages_spoken ?? data.languagesSpoken ?? [])
        : existing.languages_spoken ?? [];
    const nextAvailTypes =
      data.availability_types !== undefined || data.availabilityTypes !== undefined
        ? normalizeWithAlias(data.availability_types ?? data.availabilityTypes ?? [], SHIFT_ALIASES)
        : existing.availability_types ?? [];
    const nextCaps =
      data.care_capabilities !== undefined || data.careCapabilities !== undefined
        ? normalizeWithAlias(data.care_capabilities ?? data.careCapabilities ?? [], CAPABILITY_ALIASES)
        : existing.care_capabilities ?? [];
    const nextQuals =
      data.qualifications !== undefined
        ? sanitizeQualificationsSelfReported(data.qualifications)
        : sanitizeQualificationsSelfReported(existing.qualifications);
    const nextRadius =
      data.service_radius_km ?? data.serviceRadiusKm ?? existing.service_radius_km ?? 10;
    const nextMaxPatients =
      data.max_patients ?? data.maxPatients ?? existing.max_patients ?? 3;
    const nextHourlyRate =
      data.hourly_rate !== undefined || data.hourlyRate !== undefined
        ? (data.hourly_rate ?? data.hourlyRate ?? null)
        : existing.hourly_rate != null
          ? Number(existing.hourly_rate)
          : null;
    const nextDailyRate =
      data.daily_rate !== undefined || data.dailyRate !== undefined
        ? (data.daily_rate ?? data.dailyRate ?? null)
        : existing.daily_rate != null
          ? Number(existing.daily_rate)
          : null;
    const nextHasTraining =
      data.has_dementia_training ??
      data.hasDementiaTraining ??
      existing.has_dementia_training ??
      false;
    const nextCity =
      data.service_city !== undefined || data.serviceCity !== undefined
        ? (data.service_city ?? data.serviceCity ?? null)
        : existing.service_city ?? null;
    const nextHeadline = headlineProvided ? rawHeadline : existing.headline ?? null;
    const nextBio = bioProvided ? cleanBio : existing.bio ?? null;
    const nextTransport = transportProvided
      ? normalizedTransport
      : existing.transportation_mode ?? null;
    const nextAvailStatus = availStatusProvided
      ? rawAvailStatus
      : existing.availability_status ?? null;
    const nextTimezone = tzProvided
      ? scheduleTimezone
      : existing.schedule_timezone ?? 'Asia/Kolkata';
    const nextDirectoryConsent = consentProvided
      ? Boolean(nextConsent)
      : Boolean(existing.directory_visible_consent ?? false);

    if (nextDirectoryConsent) {
      if ((existing.publication_review_status ?? 'ACTIVE') !== 'ACTIVE') {
        throw new AppError('PROFILE_UNDER_REVIEW', 'Your caregiver profile is currently under review', 403);
      }
      const readiness = evaluateCaregiverProfileReadiness(
        existing,
        {
          professional_role: nextRole,
          bio: nextBio,
          service_city: nextCity,
          languages_spoken: nextLangs,
          directory_visible_consent: true,
          availability_status: nextAvailStatus,
          publication_review_status: existing.publication_review_status ?? 'ACTIVE',
        },
        1,
      );
      if (!readiness.profileComplete) {
        throw new AppError(
          'INCOMPLETE_DISCOVERY_PROFILE',
          `Cannot enable directory visibility consent until mandatory profile fields are completed: ${readiness.missingRequirements.filter((m) => ['NAME', 'PROFESSIONAL_ROLE', 'BIO_MIN_20_CHARS', 'SERVICE_CITY', 'LANGUAGES_SPOKEN'].includes(m)).join(', ')}`,
          422,
        );
      }
    }

    const result = await client.query(
      `INSERT INTO caregiver_profiles (
         user_id, years_of_experience, specializations, languages_spoken,
         availability_types, service_radius_km, max_patients, hourly_rate, daily_rate,
         bio, is_discoverable, professional_role, dementia_experience_years,
         has_dementia_training, care_capabilities, qualifications, service_city,
         headline, transportation_mode, availability_status, schedule_timezone,
         directory_visible_consent, directory_consent_at
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11, FALSE),$12,$13,$14,$15,$16,$17,
         $18,$19,$20,$21,$22,
         CASE WHEN $22 = TRUE THEN NOW() ELSE NULL END
       )
       ON CONFLICT (user_id) DO UPDATE SET
         years_of_experience       = EXCLUDED.years_of_experience,
         specializations           = EXCLUDED.specializations,
         languages_spoken          = EXCLUDED.languages_spoken,
         availability_types        = EXCLUDED.availability_types,
         service_radius_km         = EXCLUDED.service_radius_km,
         max_patients              = EXCLUDED.max_patients,
         hourly_rate               = EXCLUDED.hourly_rate,
         daily_rate                = EXCLUDED.daily_rate,
         bio                       = EXCLUDED.bio,
         is_discoverable           = COALESCE($11, caregiver_profiles.is_discoverable),
         professional_role         = EXCLUDED.professional_role,
         dementia_experience_years = EXCLUDED.dementia_experience_years,
         has_dementia_training     = EXCLUDED.has_dementia_training,
         care_capabilities         = EXCLUDED.care_capabilities,
         qualifications            = EXCLUDED.qualifications,
         service_city              = EXCLUDED.service_city,
         headline                  = EXCLUDED.headline,
         transportation_mode       = EXCLUDED.transportation_mode,
         availability_status       = EXCLUDED.availability_status,
         schedule_timezone         = EXCLUDED.schedule_timezone,
         directory_visible_consent = EXCLUDED.directory_visible_consent,
         directory_consent_at      = CASE
           WHEN EXCLUDED.directory_visible_consent = TRUE THEN COALESCE(caregiver_profiles.directory_consent_at, NOW())
           ELSE caregiver_profiles.directory_consent_at
         END,
         updated_at                = NOW()
       RETURNING *`,
      [
        userId,
        yearsExp,
        nextSpecs,
        nextLangs,
        nextAvailTypes,
        nextRadius,
        nextMaxPatients,
        nextHourlyRate,
        nextDailyRate,
        nextBio,
        normalizedDiscoverable,
        nextRole,
        dementiaExp,
        nextHasTraining,
        nextCaps,
        JSON.stringify(nextQuals),
        nextCity,
        nextHeadline,
        nextTransport,
        nextAvailStatus,
        nextTimezone,
        nextDirectoryConsent,
      ],
    );

    await client.query(
      `UPDATE users
       SET onboarding_complete = TRUE,
           app_locale = COALESCE($2, app_locale),
           updated_at = NOW()
       WHERE id = $1`,
      [userId, data.app_locale !== undefined ? resolveAppLocale(data.app_locale) : null],
    );

    const pubRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM caregiver_services
       WHERE caregiver_id = $1 AND is_published = TRUE AND archived_at IS NULL`,
      [userId],
    );

    await client.query('COMMIT');

    const row = { ...existing, ...result.rows[0], user_id: userId };
    const mapped = mapSelfCaregiverUserRow(row);
    const readiness = evaluateCaregiverProfileReadiness(existing, row, pubRes.rows[0]?.cnt ?? 0);
    return { ...mapped, readiness };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function updateCaregiverVisibility(
  userId: string,
  data: {
    directory_visible_consent?: boolean;
    directoryVisibleConsent?: boolean;
    availability_status?: string | null;
    availabilityStatus?: string | null;
  },
) {
  const requestedConsent =
    data.directory_visible_consent !== undefined
      ? data.directory_visible_consent
      : data.directoryVisibleConsent;
  const requestedAvailStatus =
    data.availability_status !== undefined ? data.availability_status : data.availabilityStatus;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO caregiver_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );

    const res = await client.query(
      `SELECT u.id, u.name, u.city, u.is_active, u.deleted_at, cp.*
       FROM users u
       JOIN caregiver_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'CAREGIVER'
       FOR UPDATE OF cp`,
      [userId],
    );
    const row = res.rows[0];
    if (!row || !row.is_active || row.deleted_at) {
      throw new AppError('NOT_FOUND', 'Caregiver profile not found', 404);
    }

    const nextConsent =
      requestedConsent !== undefined ? Boolean(requestedConsent) : Boolean(row.directory_visible_consent);
    const nextAvailStatus =
      requestedAvailStatus !== undefined ? requestedAvailStatus : row.availability_status ?? null;

    if (nextConsent) {
      if ((row.publication_review_status ?? 'ACTIVE') !== 'ACTIVE') {
        throw new AppError('PROFILE_UNDER_REVIEW', 'Profile is currently under review and cannot be made public', 403);
      }
      const readinessCheck = evaluateCaregiverProfileReadiness(
        row,
        { ...row, directory_visible_consent: true, availability_status: nextAvailStatus },
        1,
      );
      if (!readinessCheck.profileComplete) {
        throw new AppError(
          'INCOMPLETE_DISCOVERY_PROFILE',
          `Complete mandatory profile fields before enabling directory visibility consent: ${readinessCheck.missingRequirements.filter((m) => ['NAME', 'PROFESSIONAL_ROLE', 'BIO_MIN_20_CHARS', 'SERVICE_CITY', 'LANGUAGES_SPOKEN'].includes(m)).join(', ')}`,
          422,
        );
      }
    }

    const updatedRes = await client.query(
      `UPDATE caregiver_profiles
       SET directory_visible_consent = $2,
           directory_consent_at = CASE
             WHEN $2 = TRUE THEN COALESCE(directory_consent_at, NOW())
             ELSE directory_consent_at
           END,
           availability_status = $3,
           updated_at = NOW()
       WHERE user_id = $1
       RETURNING directory_visible_consent, directory_consent_at, availability_status, publication_review_status`,
      [userId, nextConsent, nextAvailStatus],
    );

    const svcRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM caregiver_services
       WHERE caregiver_id = $1 AND is_published = TRUE AND archived_at IS NULL`,
      [userId],
    );

    await client.query('COMMIT');

    const updated = updatedRes.rows[0];
    const publishedServicesCount = svcRes.rows[0]?.cnt ?? 0;
    const readiness = evaluateCaregiverProfileReadiness(
      row,
      { ...row, ...updated },
      publishedServicesCount,
    );

    return {
      directoryVisibleConsent: Boolean(updated.directory_visible_consent),
      directoryConsentAt: updated.directory_consent_at
        ? new Date(updated.directory_consent_at).toISOString()
        : null,
      availabilityStatus: updated.availability_status ?? null,
      publishedServicesCount,
      readiness,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getCaregiverProfile(
  caregiverId: string,
  requestingUser?: Pick<User, 'id' | 'role'> | string,
  targetPatientId?: string,
) {
  const requesterId = typeof requestingUser === 'string' ? requestingUser : requestingUser?.id;
  const requesterRole = typeof requestingUser === 'string' ? undefined : requestingUser?.role;
  const isSelf = !!(requesterId && requesterId === caregiverId);

  if (!requesterId) {
    throw new AppError('UNAUTHORIZED', 'Authentication is required', 401);
  }

  let hasActiveCircleShare = false;
  if (!isSelf) {
    const sharedRes = await pool.query(
      `SELECT 1
       FROM care_circles cc
       LEFT JOIN caregiver_relationships cr
         ON cr.circle_id = cc.id AND cr.caregiver_id = $1 AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
       WHERE cc.terminated_at IS NULL
         AND (
           (
             cr.id IS NOT NULL
             AND (
               cc.owner_id = $2
               OR EXISTS (SELECT 1 FROM care_circle_members m WHERE m.circle_id = cc.id AND m.user_id = $2)
               OR EXISTS (
                 SELECT 1 FROM patient_assignments pa
                 WHERE pa.relationship_id = cr.id AND pa.patient_id = $2 AND pa.is_active = TRUE
               )
             )
           )
           OR (
             cc.owner_id = $2
             AND EXISTS (
               SELECT 1 FROM care_circle_members m_cg
               WHERE m_cg.circle_id = cc.id AND m_cg.user_id = $1
             )
           )
         )
       LIMIT 1`,
      [caregiverId, requesterId],
    );
    hasActiveCircleShare = sharedRes.rows.length > 0;

    if (!hasActiveCircleShare) {
      if (requesterRole && requesterRole !== 'PATIENT' && requesterRole !== 'FAMILY') {
        throw new AppError('ROLE_NOT_PERMITTED', 'Caregiver profiles are not viewable by other caregivers', 403);
      }
      const { validateDiscoveryAccess } = await import('../discovery/discovery.service');
      const actor = { id: requesterId, role: (requesterRole || 'PATIENT') as UserRole } as User;
      await validateDiscoveryAccess(actor, targetPatientId);
    }
  }

  const publicVisibilityGuard =
    isSelf || hasActiveCircleShare
      ? ''
      : `AND cp.directory_visible_consent = TRUE
         AND cp.availability_status IS DISTINCT FROM 'PAUSED'
         AND cp.publication_review_status = 'ACTIVE'
         AND EXISTS (
           SELECT 1 FROM caregiver_services cs
           WHERE cs.caregiver_id = cp.user_id
             AND cs.is_published = TRUE
             AND cs.archived_at IS NULL
             AND cs.publication_review_status IN ('PENDING_AUTO_CHECK', 'APPROVED')
         )`;

  const result = await pool.query(
    `SELECT cp.user_id, cp.headline, cp.years_of_experience, cp.specializations, cp.languages_spoken,
            cp.availability_types, cp.service_radius_km, cp.max_patients,
            cp.hourly_rate, cp.daily_rate, cp.bio, cp.directory_visible_consent, cp.directory_consent_at,
            cp.transportation_mode, cp.availability_status, cp.schedule_timezone, cp.publication_review_status,
            cp.professional_role, cp.dementia_experience_years, cp.care_capabilities,
            cp.qualifications, cp.has_dementia_training, cp.service_city, cp.updated_at,
            u.name, u.photo_url, u.city, u.preferred_language
     FROM caregiver_profiles cp
     JOIN users u ON u.id = cp.user_id
     WHERE cp.user_id = $1
       AND u.role = 'CAREGIVER'
       AND u.is_active = TRUE
       AND u.deleted_at IS NULL
       ${publicVisibilityGuard}`,
    [caregiverId],
  );
  if (!result.rows[0]) throw new AppError('NOT_FOUND', 'Caregiver profile not found or not discoverable', 404);
  const row = result.rows[0];

  const publicProfile: Record<string, any> = {
    user_id: row.user_id,
    caregiverId: row.user_id,
    name: row.name,
    photo_url: row.photo_url || null,
    photoUrl: row.photo_url || null,
    headline: row.headline || null,
    city: row.service_city || row.city || null,
    preferred_language: resolvePreferredLanguage(row.preferred_language),
    professional_role: row.professional_role ? normalizeRoleId(row.professional_role) : null,
    professionalRole: row.professional_role ? normalizeRoleId(row.professional_role) : null,
    years_of_experience: row.years_of_experience ?? 0,
    yearsExperience: row.years_of_experience ?? 0,
    dementia_experience_years: row.dementia_experience_years ?? 0,
    dementiaExperienceYears: row.dementia_experience_years ?? 0,
    has_dementia_training: Boolean(row.has_dementia_training),
    hasDementiaTraining: Boolean(row.has_dementia_training),
    care_capabilities: row.care_capabilities || [],
    careCapabilities: row.care_capabilities || [],
    specializations: row.specializations || [],
    qualifications: sanitizeQualificationsSelfReported(row.qualifications),
    languages_spoken: row.languages_spoken || [],
    languagesSpoken: row.languages_spoken || [],
    availability_types: row.availability_types || [],
    availabilityTypes: row.availability_types || [],
    transportation_mode: row.transportation_mode ?? null,
    transportationMode: row.transportation_mode ?? null,
    availability_status: row.availability_status ?? null,
    availabilityStatus: row.availability_status ?? null,
    schedule_timezone: row.schedule_timezone || 'Asia/Kolkata',
    scheduleTimezone: row.schedule_timezone || 'Asia/Kolkata',
    service_city: row.service_city || row.city || null,
    serviceCity: row.service_city || row.city || null,
    service_radius_km: row.service_radius_km ?? 10,
    serviceRadiusKm: row.service_radius_km ?? 10,
    hourly_rate: row.hourly_rate != null ? parseFloat(row.hourly_rate) : null,
    hourlyRate: row.hourly_rate != null ? parseFloat(row.hourly_rate) : null,
    daily_rate: row.daily_rate != null ? parseFloat(row.daily_rate) : null,
    dailyRate: row.daily_rate != null ? parseFloat(row.daily_rate) : null,
    bio: row.bio || null,
    aboutMe: row.bio || null,
    qualification_source: 'SELF_REPORTED',
    updated_at: row.updated_at,
  };

  if (isSelf) {
    publicProfile.max_patients = row.max_patients ?? 3;
    publicProfile.maxPatients = row.max_patients ?? 3;
    publicProfile.directory_visible_consent = Boolean(row.directory_visible_consent);
    publicProfile.directoryVisibleConsent = Boolean(row.directory_visible_consent);
    publicProfile.directory_consent_at = row.directory_consent_at
      ? new Date(row.directory_consent_at).toISOString()
      : null;
  }

  return publicProfile;
}

// ─── Family Profile ──────────────────────────────────────────────────────────

export async function upsertFamilyProfile(userId: string, data: any) {
  const result = await pool.query(
    `INSERT INTO family_profiles (
       user_id,
       relation_label,
       proximity,
       involvement_interests,
       avatar_url,
       notify_on_breach,
       notify_on_missed_critical,
       notify_on_sos,
       notify_on_daily_digest,
       digest_frequency,
       whatsapp_number
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (user_id) DO UPDATE SET
       relation_label            = COALESCE(EXCLUDED.relation_label, family_profiles.relation_label),
       proximity                 = COALESCE(EXCLUDED.proximity, family_profiles.proximity),
       involvement_interests     = COALESCE(EXCLUDED.involvement_interests, family_profiles.involvement_interests),
       avatar_url                = COALESCE(EXCLUDED.avatar_url, family_profiles.avatar_url),
       notify_on_breach          = COALESCE(EXCLUDED.notify_on_breach, family_profiles.notify_on_breach),
       notify_on_missed_critical = COALESCE(EXCLUDED.notify_on_missed_critical, family_profiles.notify_on_missed_critical),
       notify_on_sos             = COALESCE(EXCLUDED.notify_on_sos, family_profiles.notify_on_sos),
       notify_on_daily_digest    = COALESCE(EXCLUDED.notify_on_daily_digest, family_profiles.notify_on_daily_digest),
       digest_frequency          = COALESCE(EXCLUDED.digest_frequency, family_profiles.digest_frequency),
       whatsapp_number           = COALESCE(EXCLUDED.whatsapp_number, family_profiles.whatsapp_number),
       updated_at                = NOW()
     RETURNING *`,
    [
      userId,
      data.relation_label ?? null,
      data.proximity ?? null,
      data.involvement_interests ?? [],
      data.avatar_url ?? null,
      data.notify_on_breach ?? true,
      data.notify_on_missed_critical ?? true,
      data.notify_on_sos ?? true,
      data.notify_on_daily_digest ?? true,
      data.digest_frequency ?? 'DAILY',
      data.whatsapp_number ?? null,
    ],
  );

  const syncedAvatarUrl = data.avatar_url ?? data.photo_url ?? null;
  await pool.query(
    `UPDATE users
     SET onboarding_complete = TRUE,
         photo_url = COALESCE($2, photo_url),
         app_locale = COALESCE($3, app_locale),
         updated_at = NOW()
     WHERE id = $1`,
    [
      userId,
      syncedAvatarUrl,
      data.app_locale !== undefined ? resolveAppLocale(data.app_locale) : null,
    ],
  );

  return result.rows[0];
}

// ─── Account Deletion (01-IDENTITY.md §6, 11-ACCOUNT-AND-SETTINGS.md §11) ──────

export async function deleteAccount(userId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Fetch user
    const userRes = await client.query(
      'SELECT id, role, phone, email, firebase_uid, is_active FROM users WHERE id = $1 FOR UPDATE',
      [userId]
    );
    const user = userRes.rows[0];
    if (!user || !user.is_active) {
      throw new AppError('USER_NOT_FOUND', 'Active user not found', 404);
    }

    // 2. Check if user owns an active Care Circle
    const ownedCircles = await client.query(
      'SELECT id, name FROM care_circles WHERE owner_id = $1 AND terminated_at IS NULL',
      [userId]
    );
    if (ownedCircles.rows.length > 0) {
      throw new AppError(
        'CANNOT_DELETE_CIRCLE_OWNER',
        `Cannot delete account while you own active Care Circle(s) (${ownedCircles.rows.map((r: any) => r.name).join(', ')}). You must transfer ownership or terminate the Circle first.`,
        400
      );
    }

    // 3. Resolve Caregiver relationships and assignments
    await client.query(
      `UPDATE caregiver_relationships
       SET status = 'TERMINATED', ended_at = NOW(), termination_reason = 'ACCOUNT_DELETED'
       WHERE caregiver_id = $1 AND status != 'TERMINATED'`,
      [userId]
    );
    await client.query(
      `UPDATE patient_assignments
       SET is_active = FALSE
       WHERE relationship_id IN (SELECT id FROM caregiver_relationships WHERE caregiver_id = $1)`,
      [userId]
    );
    // 4. Resolve Patient dependencies
    let affectedCircleIds: string[] = [];
    if (user.role === 'PATIENT') {
      const associatedCircles = await client.query(
        'SELECT circle_id FROM patient_circle_associations WHERE patient_id = $1',
        [userId]
      );
      affectedCircleIds = associatedCircles.rows.map((row: any) => row.circle_id);

      await client.query(
        `UPDATE patient_assignments SET is_active = FALSE WHERE patient_id = $1`,
        [userId]
      );
      await client.query(
        `DELETE FROM safe_zone_monitors WHERE patient_id = $1`,
        [userId]
      );
      if (affectedCircleIds.length > 0) {
        // Deactivate zones that no longer monitor any Patient, retaining configuration.
        await client.query(
          `UPDATE safe_zones z
           SET is_active = FALSE, updated_at = NOW()
           WHERE z.circle_id = ANY($1::uuid[])
             AND z.is_active = TRUE
             AND NOT EXISTS (
               SELECT 1 FROM safe_zone_monitors szm WHERE szm.safe_zone_id = z.id
             )`,
          [affectedCircleIds]
        );
      }
      await client.query(
        `DELETE FROM patient_circle_associations WHERE patient_id = $1`,
        [userId]
      );
      await client.query(
        `UPDATE care_requests SET status = 'WITHDRAWN', updated_at = NOW() WHERE patient_id = $1 AND status = 'PENDING'`,
        [userId]
      );
    }

    // Pending requests initiated by this account are withdrawn; requests where this
    // account is the requested caregiver are declined because the caregiver is unavailable.
    await client.query(
      `UPDATE care_requests SET status = 'WITHDRAWN', updated_at = NOW() WHERE requester_id = $1 AND status = 'PENDING'`,
      [userId]
    );
    await client.query(
      `UPDATE care_requests SET status = 'DECLINED', updated_at = NOW() WHERE caregiver_id = $1 AND status = 'PENDING'`,
      [userId]
    );

    // 5. Clean up circle memberships and permissions for non-owner
    const memberships = await client.query(
      `SELECT id FROM care_circle_members WHERE user_id = $1`,
      [userId]
    );
    for (const m of memberships.rows) {
      await client.query(`DELETE FROM circle_permissions WHERE member_id = $1`, [m.id]);
    }
    await client.query(`DELETE FROM care_circle_members WHERE user_id = $1`, [userId]);

    // Clean up circle invitations / join requests
    await client.query(
      `UPDATE circle_join_requests SET status = 'REJECTED', reviewed_at = NOW() WHERE user_id = $1 AND status = 'PENDING'`,
      [userId]
    );
    await client.query(
      `UPDATE circle_invitations SET status = 'REVOKED' WHERE created_by = $1 AND status = 'ACTIVE'`,
      [userId]
    );

    // 6. Invalidate sessions and registered devices
    await client.query(`DELETE FROM device_registry WHERE user_id = $1`, [userId]);

    // 7. Remove profiles and state tables. Failures here must abort the transaction
    // rather than leave a partially deleted account.
    await client.query(`DELETE FROM patient_states WHERE patient_id = $1`, [userId]);
    await client.query(`DELETE FROM patient_profiles WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM caregiver_profiles WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM family_profiles WHERE user_id = $1`, [userId]);

    // 8. Tombstone user to preserve audit integrity while revoking credentials and unblocking re-registration
    const delPrefix = 'DEL_' + String(userId).replace(/-/g, '').slice(0, 16);
    await client.query(
      `UPDATE users
       SET is_active = FALSE,
           deleted_at = NOW(),
           name = 'Deleted User',
           phone = $2,
           firebase_uid = $3,
           email = NULL,
           photo_url = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [userId, delPrefix, delPrefix]
    );

    await client.query('COMMIT');

    // 9. Live sockets for the deleted account are terminated, and remaining Circle
    // participants are resynchronized if a Patient's access was removed.
    await disconnectUserSockets(userId);
    for (const circleId of new Set(affectedCircleIds)) {
      await syncCircleSocketRooms(circleId);
    }

    // 10. Remove from Firebase Auth to permit clean phone re-registration
    if (user.firebase_uid && !user.firebase_uid.startsWith('mock-') && !user.firebase_uid.startsWith('DEL_')) {
      try {
        await adminAuth.deleteUser(user.firebase_uid);
        console.log(`[deleteAccount] Deleted Firebase Auth credential for account ${user.id}`);
      } catch (fbErr: any) {
        console.warn(`[deleteAccount] Firebase Auth user delete notice:`, fbErr?.message);
      }
    }

    return { success: true, message: 'Account deleted successfully' };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ─── Phone Number Change (01-IDENTITY.md §5) ──────────────────────────────────

export async function changePhoneNumber(userId: string, newPhone: string, newPhoneToken?: string) {
  const cleanPhone = (newPhone || '').trim();
  if (!cleanPhone || cleanPhone.length < 8) {
    throw new AppError('VALIDATION_ERROR', 'A valid phone number is required', 400);
  }

  if (!newPhoneToken || !newPhoneToken.trim()) {
    throw new AppError(
      'VERIFICATION_TOKEN_REQUIRED',
      'A verified Firebase phone token is required to change phone numbers',
      400,
    );
  }

  let verifiedPhone = cleanPhone;
  let newFirebaseUid: string | undefined;

  try {
    if (newPhoneToken.startsWith('mock-dev-') && isDevAuthBypassAllowed()) {
      verifiedPhone = cleanPhone;
    } else {
      const decoded = await adminAuth.verifyIdToken(newPhoneToken);
      if (!decoded.phone_number) {
        throw new AppError(
          'VERIFICATION_TOKEN_REQUIRED',
          'Phone verification claim missing in Firebase token',
          401,
        );
      }
      if (decoded.phone_number !== cleanPhone) {
        throw new AppError(
          'FORBIDDEN',
          'Verified phone token does not match requested phone number',
          403,
        );
      }
      verifiedPhone = decoded.phone_number;
      newFirebaseUid = decoded.uid;
    }
  } catch (authErr: any) {
    if (authErr instanceof AppError) throw authErr;
    throw new AppError('UNAUTHORIZED', 'Invalid or expired phone verification token', 401);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Check user exists and is active
    const userRes = await client.query(
      'SELECT id, phone FROM users WHERE id = $1 AND is_active = TRUE AND deleted_at IS NULL FOR UPDATE',
      [userId]
    );
    if (!userRes.rows[0]) {
      throw new AppError('USER_NOT_FOUND', 'Active user not found', 404);
    }

    if (userRes.rows[0].phone === verifiedPhone) {
      throw new AppError('VALIDATION_ERROR', 'New phone number must be different from current phone number', 400);
    }

    // Check if new phone already belongs to another active account
    const conflictRes = await client.query(
      'SELECT id FROM users WHERE phone = $1 AND id != $2 AND is_active = TRUE AND deleted_at IS NULL',
      [verifiedPhone, userId]
    );
    if (conflictRes.rows.length > 0) {
      throw new AppError('PHONE_ALREADY_EXISTS', 'This phone number already belongs to another SureStep account', 409);
    }

    // Atomically update phone number
    const updateRes = await client.query(
      `UPDATE users
       SET phone = $1,
           firebase_uid = COALESCE($2, firebase_uid),
           updated_at = NOW()
       WHERE id = $3
       RETURNING id, name, phone, email, role, preferred_language, app_locale, is_active, onboarding_complete`,
      [verifiedPhone, newFirebaseUid || null, userId]
    );

    await client.query('COMMIT');
    const row = updateRes.rows[0];
    return row
      ? {
          ...row,
          preferred_language: resolvePreferredLanguage(row.preferred_language),
          app_locale: resolveAppLocale(row.app_locale),
        }
      : row;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
