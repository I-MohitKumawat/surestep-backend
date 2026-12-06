"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.evaluateFamilyCareDiscoveryAuth = evaluateFamilyCareDiscoveryAuth;
exports.validateDiscoveryAccess = validateDiscoveryAccess;
exports.searchServices = searchServices;
exports.searchCaregivers = searchCaregivers;
exports.getCaregiverProfileById = getCaregiverProfileById;
const config_1 = __importDefault(require("../../db/config"));
const AppError_1 = require("../../shared/errors/AppError");
const careTaxonomy_1 = require("../../shared/constants/careTaxonomy");
const cityNormalizer_1 = require("./cityNormalizer");
const servicesAndAvailability_service_1 = require("../marketplace/servicesAndAvailability.service");
async function evaluateFamilyCareDiscoveryAuth(familyUserId, targetPatientId) {
    const circleCheck = await config_1.default.query(`SELECT pca.circle_id, c.owner_id, u.city AS patient_city
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     JOIN users u ON u.id = pca.patient_id
     WHERE pca.patient_id = $1 AND c.terminated_at IS NULL`, [targetPatientId]);
    if (circleCheck.rows.length > 0) {
        for (const row of circleCheck.rows) {
            if (row.owner_id === familyUserId) {
                return {
                    hasActiveRelationship: true,
                    relationshipType: 'CIRCLE_OWNER',
                    relationshipStatus: 'ACTIVE',
                    hasCareResponsibility: true,
                    canDiscoverCaregivers: true,
                    patientCity: row.patient_city || null,
                };
            }
            const permRes = await config_1.default.query(`SELECT 1 FROM circle_permissions p
         JOIN care_circle_members m ON p.member_id = m.id
         WHERE m.circle_id = $1 AND m.user_id = $2 AND p.permission_name = 'Search/Request Caregivers'`, [row.circle_id, familyUserId]);
            if (permRes.rows.length > 0) {
                return {
                    hasActiveRelationship: true,
                    relationshipType: 'CIRCLE_MEMBER',
                    relationshipStatus: 'ACTIVE',
                    hasCareResponsibility: true,
                    canDiscoverCaregivers: true,
                    patientCity: row.patient_city || null,
                };
            }
        }
    }
    return {
        hasActiveRelationship: false,
        relationshipType: null,
        relationshipStatus: null,
        hasCareResponsibility: false,
        canDiscoverCaregivers: false,
        patientCity: null,
    };
}
async function validateDiscoveryAccess(user, targetPatientId) {
    const role = user.role;
    if (role !== 'PATIENT' && role !== 'FAMILY') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Care discovery is only available to patients and family members', 403);
    }
    if (role === 'PATIENT') {
        const profileRes = await config_1.default.query(`SELECT onboarding_source, can_find_caregivers FROM patient_profiles WHERE user_id = $1`, [user.id]);
        const profile = profileRes.rows[0];
        const canFindCaregivers = profile
            ? (profile.can_find_caregivers !== undefined && profile.can_find_caregivers !== null
                ? Boolean(profile.can_find_caregivers)
                : profile.onboarding_source !== 'FAMILY')
            : false;
        if (!canFindCaregivers) {
            throw new AppError_1.AppError('DISCOVERY_MANAGED_BY_FAMILY', 'Caregiver discovery for this patient is currently managed by their care circle.', 403);
        }
        if (targetPatientId && targetPatientId !== user.id) {
            throw new AppError_1.AppError('TARGET_PATIENT_UNAUTHORIZED', 'Patients can only search for care on their own behalf', 403);
        }
        return { targetPatientCity: user.city || null };
    }
    if (role === 'FAMILY') {
        if (!targetPatientId) {
            throw new AppError_1.AppError('TARGET_PATIENT_REQUIRED', 'A target patient context (targetPatientId) is required for family care discovery', 403);
        }
        const auth = await evaluateFamilyCareDiscoveryAuth(user.id, targetPatientId);
        if (!auth.hasActiveRelationship) {
            throw new AppError_1.AppError('TARGET_PATIENT_UNAUTHORIZED', 'You are not authorized to search for caregivers on behalf of this patient', 403);
        }
        if (!auth.canDiscoverCaregivers) {
            throw new AppError_1.AppError('INSUFFICIENT_CARE_PERMISSION', 'Your relationship tier does not permit arranging professional care for this patient', 403);
        }
        return { targetPatientCity: auth.patientCity };
    }
    return {};
}
// ─── Shared SQL Helpers ───────────────────────────────────────────────────────
const SERVICE_HOURLY_RATE_SQL = `
  CASE
    WHEN cs.rate_type = 'HOURLY' THEN cs.rate_amount_inr
    WHEN cs.secondary_rate_type = 'HOURLY' THEN cs.secondary_rate_amount_inr
    ELSE NULL
  END
`;
const SERVICE_DAILY_RATE_SQL = `
  CASE
    WHEN cs.rate_type = 'DAILY' THEN cs.rate_amount_inr
    WHEN cs.secondary_rate_type = 'DAILY' THEN cs.secondary_rate_amount_inr
    ELSE NULL
  END
`;
function mapPublicServiceRow(row) {
    const { hourlyRateInr, dailyRateInr } = (0, servicesAndAvailability_service_1.extractHourlyAndDailyRates)(row);
    return {
        serviceId: row.id || row.service_id,
        caregiverId: row.caregiver_id,
        title: row.title,
        serviceRole: (0, careTaxonomy_1.normalizeRoleId)(row.service_role) || row.service_role,
        summary: row.summary,
        capabilities: row.capabilities || [],
        specializations: row.specializations || [],
        scheduleTypes: row.schedule_types || [],
        supportedShifts: row.supported_shifts || [],
        rateType: row.rate_type,
        rateAmountInr: Number(row.rate_amount_inr),
        secondaryRateType: row.secondary_rate_type ?? null,
        secondaryRateAmountInr: row.secondary_rate_amount_inr != null ? Number(row.secondary_rate_amount_inr) : null,
        hourlyRateInr,
        dailyRateInr,
        serviceCity: row.service_city,
        serviceRadiusKm: Number(row.service_radius_km ?? 10),
        publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    };
}
function buildDiscoveryFilters(params, targetPatientCity) {
    const whereValues = [];
    let paramIdx = 1;
    const caregiverClauses = [
        `u.role = 'CAREGIVER'`,
        `u.is_active = TRUE`,
        `u.deleted_at IS NULL`,
        `cp.directory_visible_consent = TRUE`,
        `cp.availability_status IS DISTINCT FROM 'PAUSED'`,
        `COALESCE(cp.publication_review_status, 'ACTIVE') = 'ACTIVE'`,
    ];
    const serviceClauses = [
        `cs.is_published = TRUE`,
        `cs.archived_at IS NULL`,
        `COALESCE(cs.publication_review_status, 'APPROVED') IN ('PENDING_AUTO_CHECK', 'APPROVED')`,
    ];
    // Text query (note: placed as shared service-level/caregiver-level predicate)
    const searchText = params.search || params.query;
    if (searchText && searchText.trim().length > 0) {
        const pattern = `%${searchText.trim()}%`;
        whereValues.push(pattern);
        const p = `$${paramIdx++}`;
        serviceClauses.push(`(
      u.name ILIKE ${p} OR
      COALESCE(cp.headline, '') ILIKE ${p} OR
      COALESCE(cp.bio, '') ILIKE ${p} OR
      COALESCE(cs.title, '') ILIKE ${p} OR
      COALESCE(cs.summary, '') ILIKE ${p} OR
      COALESCE(cs.service_role, '') ILIKE ${p} OR
      array_to_string(cs.specializations, ' ') ILIKE ${p} OR
      array_to_string(cs.capabilities, ' ') ILIKE ${p} OR
      cp.qualifications::text ILIKE ${p} OR
      COALESCE(cs.service_city, cp.service_city, u.city) ILIKE ${p}
    )`);
    }
    // Professional / Service Role
    const roleFilter = params.professionalRole || params.role;
    if (roleFilter && roleFilter.trim().length > 0) {
        const canonicalRole = (0, careTaxonomy_1.normalizeRoleId)(roleFilter);
        const trimmed = roleFilter.trim();
        if (canonicalRole && canonicalRole !== trimmed) {
            const roleAliases = Object.entries(careTaxonomy_1.ROLE_ALIASES)
                .filter(([, target]) => target === canonicalRole)
                .map(([alias]) => alias);
            const variants = Array.from(new Set([canonicalRole, trimmed, ...roleAliases]));
            whereValues.push(variants);
            serviceClauses.push(`LOWER(COALESCE(cs.service_role, '')) = ANY(SELECT LOWER(x) FROM unnest($${paramIdx}::text[]) AS x)`);
            paramIdx++;
        }
        else {
            whereValues.push(`%${trimmed}%`);
            serviceClauses.push(`cs.service_role ILIKE $${paramIdx++}`);
        }
    }
    if (params.dementiaExperience === true) {
        caregiverClauses.push(`(cp.has_dementia_training = TRUE OR cp.dementia_experience_years > 0)`);
    }
    if (params.minExperienceYears != null && params.minExperienceYears > 0) {
        whereValues.push(params.minExperienceYears);
        caregiverClauses.push(`cp.years_of_experience >= $${paramIdx++}`);
    }
    if (params.transportationMode) {
        whereValues.push(params.transportationMode);
        caregiverClauses.push(`cp.transportation_mode = $${paramIdx++}`);
    }
    if (params.availabilityStatus) {
        whereValues.push(params.availabilityStatus);
        caregiverClauses.push(`cp.availability_status = $${paramIdx++}`);
    }
    if (params.capabilities && params.capabilities.length > 0) {
        whereValues.push((0, careTaxonomy_1.expandFilterAliases)(params.capabilities, careTaxonomy_1.CAPABILITY_ALIASES));
        serviceClauses.push(`cs.capabilities && $${paramIdx++}::text[]`);
    }
    if (params.specializations && params.specializations.length > 0) {
        whereValues.push((0, careTaxonomy_1.expandFilterAliases)(params.specializations, careTaxonomy_1.SPECIALIZATION_ALIASES));
        serviceClauses.push(`cs.specializations && $${paramIdx++}::text[]`);
    }
    if (params.languages && params.languages.length > 0) {
        whereValues.push(params.languages);
        caregiverClauses.push(`cp.languages_spoken && $${paramIdx++}::text[]`);
    }
    if (params.availability && params.availability.length > 0) {
        const expandedShifts = (0, careTaxonomy_1.expandFilterAliases)(params.availability, careTaxonomy_1.SHIFT_ALIASES);
        whereValues.push(expandedShifts);
        const p = `$${paramIdx++}`;
        serviceClauses.push(`cs.supported_shifts && ${p}::text[]`);
    }
    if (params.dayOfWeek && params.dayOfWeek.length > 0) {
        whereValues.push(params.dayOfWeek);
        serviceClauses.push(`EXISTS (
      SELECT 1 FROM caregiver_availability_slots cas_day
      WHERE cas_day.caregiver_id = u.id
        AND cas_day.is_active = TRUE
        AND cas_day.day_of_week = ANY($${paramIdx++}::smallint[])
        AND cas_day.shift_code = ANY(cs.supported_shifts)
    )`);
    }
    if (params.city && params.city.trim().length > 0) {
        const aliases = (0, cityNormalizer_1.getCityAliases)(params.city);
        if (aliases.length > 0) {
            whereValues.push((0, cityNormalizer_1.buildCityRegexPattern)(aliases));
            serviceClauses.push(`COALESCE(cs.service_city, cp.service_city, u.city) ~* $${paramIdx++}`);
        }
    }
    let localMatchPattern = null;
    if (!params.city && targetPatientCity && targetPatientCity.trim().length > 0) {
        const patientAliases = (0, cityNormalizer_1.getCityAliases)(targetPatientCity);
        if (patientAliases.length > 0) {
            localMatchPattern = (0, cityNormalizer_1.buildCityRegexPattern)(patientAliases);
        }
    }
    if (params.rateType === 'HOURLY') {
        serviceClauses.push(`(${SERVICE_HOURLY_RATE_SQL}) IS NOT NULL`);
    }
    else if (params.rateType === 'DAILY') {
        serviceClauses.push(`(${SERVICE_DAILY_RATE_SQL}) IS NOT NULL`);
    }
    if (params.maxHourlyRate != null && params.maxHourlyRate > 0) {
        whereValues.push(params.maxHourlyRate);
        serviceClauses.push(`(${SERVICE_HOURLY_RATE_SQL}) IS NOT NULL AND (${SERVICE_HOURLY_RATE_SQL}) <= $${paramIdx++}`);
    }
    if (params.maxDailyRate != null && params.maxDailyRate > 0) {
        whereValues.push(params.maxDailyRate);
        serviceClauses.push(`(${SERVICE_DAILY_RATE_SQL}) IS NOT NULL AND (${SERVICE_DAILY_RATE_SQL}) <= $${paramIdx++}`);
    }
    return {
        whereValues,
        caregiverClauses,
        serviceClauses,
        localMatchPattern,
        nextParamIdx: paramIdx,
    };
}
async function fetchAvailabilitySlotsByCaregiverIds(caregiverIds) {
    const map = new Map();
    if (caregiverIds.length === 0)
        return map;
    const res = await config_1.default.query(`SELECT * FROM caregiver_availability_slots
     WHERE caregiver_id = ANY($1::uuid[]) AND is_active = TRUE
     ORDER BY day_of_week ASC, start_time_local ASC NULLS FIRST, shift_code ASC`, [caregiverIds]);
    for (const row of res.rows) {
        const list = map.get(row.caregiver_id) || [];
        list.push((0, servicesAndAvailability_service_1.mapAvailabilitySlotDTO)(row));
        map.set(row.caregiver_id, list);
    }
    return map;
}
// ─── Service-Centric Discovery (`GET /care/discovery/services`) ───────────────
async function searchServices(inputParams, user) {
    const params = {
        page: 1,
        limit: 20,
        sortBy: 'newest',
        ...inputParams,
    };
    const { targetPatientCity } = await validateDiscoveryAccess(user, params.targetPatientId);
    const built = buildDiscoveryFilters(params, targetPatientCity);
    const allWhere = [...built.caregiverClauses, ...built.serviceClauses].join(' AND ');
    const useDailySort = params.rateType === 'DAILY' || (params.maxDailyRate != null && params.maxHourlyRate == null);
    const dir = params.sortOrder === 'asc' ? 'ASC' : params.sortOrder === 'desc' ? 'DESC' : null;
    const fromSql = `
    FROM caregiver_services cs
    JOIN users u ON u.id = cs.caregiver_id
    JOIN caregiver_profiles cp ON cp.user_id = u.id
    WHERE ${allWhere}
  `;
    // Separate count query fixes inaccurate pagination totals when page exceeds totalPages
    const countRes = await config_1.default.query(`SELECT COUNT(*)::int AS total ${fromSql}`, built.whereValues);
    const total = countRes.rows[0]?.total ?? 0;
    const dataValues = [...built.whereValues];
    let nextIdx = built.nextParamIdx;
    let localMatchIdx = null;
    if (params.sortBy === 'newest' && built.localMatchPattern) {
        dataValues.push(built.localMatchPattern);
        localMatchIdx = nextIdx++;
    }
    let orderClause;
    switch (params.sortBy) {
        case 'experience':
            orderClause = `ORDER BY cp.years_of_experience ${dir ?? 'DESC'}, cs.updated_at DESC, cs.id ASC`;
            break;
        case 'price_asc':
            orderClause = useDailySort
                ? `ORDER BY (${SERVICE_DAILY_RATE_SQL}) ASC NULLS LAST, cs.updated_at DESC, cs.id ASC`
                : `ORDER BY (${SERVICE_HOURLY_RATE_SQL}) ASC NULLS LAST, cs.updated_at DESC, cs.id ASC`;
            break;
        case 'price_desc':
            orderClause = useDailySort
                ? `ORDER BY (${SERVICE_DAILY_RATE_SQL}) DESC NULLS LAST, cs.updated_at DESC, cs.id ASC`
                : `ORDER BY (${SERVICE_HOURLY_RATE_SQL}) DESC NULLS LAST, cs.updated_at DESC, cs.id ASC`;
            break;
        case 'newest':
        default: {
            const localOrder = localMatchIdx != null
                ? `(CASE WHEN COALESCE(cs.service_city, cp.service_city, u.city) ~* $${localMatchIdx} THEN 0 ELSE 1 END) ASC, `
                : '';
            orderClause = `ORDER BY ${localOrder}cs.published_at ${dir ?? 'DESC'} NULLS LAST, cs.updated_at ${dir ?? 'DESC'}, cs.id ASC`;
            break;
        }
    }
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(50, Math.max(1, params.limit || 20));
    const totalPages = total === 0 ? 1 : Math.ceil(total / limit);
    const hasMore = page < totalPages;
    const offset = (page - 1) * limit;
    dataValues.push(limit, offset);
    const limitParam = `$${nextIdx++}`;
    const offsetParam = `$${nextIdx++}`;
    const dataSql = `
    SELECT
      cs.*,
      u.id AS caregiver_id,
      u.name AS caregiver_name,
      u.photo_url AS caregiver_photo_url,
      cp.headline AS caregiver_headline,
      cp.years_of_experience,
      cp.dementia_experience_years,
      cp.has_dementia_training,
      cp.languages_spoken,
      cp.transportation_mode,
      cp.availability_status,
      cp.schedule_timezone
    ${fromSql}
    ${orderClause}
    LIMIT ${limitParam} OFFSET ${offsetParam}
  `;
    const rowsRes = await config_1.default.query(dataSql, dataValues);
    const cgIds = Array.from(new Set(rowsRes.rows.map((r) => r.caregiver_id)));
    const availMap = await fetchAvailabilitySlotsByCaregiverIds(cgIds);
    const services = rowsRes.rows.map((row) => ({
        service: mapPublicServiceRow(row),
        caregiver: {
            caregiverId: row.caregiver_id,
            name: row.caregiver_name,
            photoUrl: row.caregiver_photo_url || null,
            headline: row.caregiver_headline || null,
            yearsOfExperience: row.years_of_experience || 0,
            dementiaExperienceYears: row.dementia_experience_years || 0,
            hasDementiaTraining: Boolean(row.has_dementia_training),
            languagesSpoken: row.languages_spoken || [],
            transportationMode: row.transportation_mode ?? null,
            availabilityStatus: row.availability_status ?? null,
            scheduleTimezone: row.schedule_timezone || 'Asia/Kolkata',
            isBookingSchedule: false,
            qualificationSource: 'SELF_REPORTED',
        },
        availabilitySlots: availMap.get(row.caregiver_id) || [],
    }));
    return {
        services,
        pagination: {
            total,
            page,
            limit,
            totalPages,
            hasMore,
        },
    };
}
// ─── Caregiver-Centric Service-Aware Discovery (`GET /care/discovery/caregivers`) ──
async function searchCaregivers(inputParams, user) {
    const params = {
        page: 1,
        limit: 20,
        sortBy: 'newest',
        ...inputParams,
    };
    const { targetPatientCity } = await validateDiscoveryAccess(user, params.targetPatientId);
    const built = buildDiscoveryFilters(params, targetPatientCity);
    const caregiverExistsSubquery = `
    EXISTS (
      SELECT 1
      FROM caregiver_services cs
      WHERE cs.caregiver_id = u.id
        AND ${built.serviceClauses.join(' AND ')}
    )
  `;
    const whereClause = [...built.caregiverClauses, caregiverExistsSubquery].join(' AND ');
    const useDailySort = params.rateType === 'DAILY' || (params.maxDailyRate != null && params.maxHourlyRate == null);
    const dir = params.sortOrder === 'asc' ? 'ASC' : params.sortOrder === 'desc' ? 'DESC' : null;
    const minMatchingHourlyExpr = `(
    SELECT MIN(${SERVICE_HOURLY_RATE_SQL})
    FROM caregiver_services cs
    WHERE cs.caregiver_id = u.id AND ${built.serviceClauses.join(' AND ')}
  )`;
    const minMatchingDailyExpr = `(
    SELECT MIN(${SERVICE_DAILY_RATE_SQL})
    FROM caregiver_services cs
    WHERE cs.caregiver_id = u.id AND ${built.serviceClauses.join(' AND ')}
  )`;
    const fromSql = `
    FROM users u
    JOIN caregiver_profiles cp ON cp.user_id = u.id
    WHERE ${whereClause}
  `;
    // Separate COUNT query ensures accurate total even when page > totalPages
    const countRes = await config_1.default.query(`SELECT COUNT(*)::int AS total ${fromSql}`, built.whereValues);
    const total = countRes.rows[0]?.total ?? 0;
    const dataValues = [...built.whereValues];
    let nextIdx = built.nextParamIdx;
    let localMatchIdx = null;
    if (params.sortBy === 'newest' && built.localMatchPattern) {
        dataValues.push(built.localMatchPattern);
        localMatchIdx = nextIdx++;
    }
    let orderClause;
    switch (params.sortBy) {
        case 'experience':
            orderClause = `ORDER BY cp.years_of_experience ${dir ?? 'DESC'}, u.name ASC, u.id ASC`;
            break;
        case 'price_asc':
            orderClause = useDailySort
                ? `ORDER BY (${minMatchingDailyExpr}) ASC NULLS LAST, u.name ASC, u.id ASC`
                : `ORDER BY (${minMatchingHourlyExpr}) ASC NULLS LAST, u.name ASC, u.id ASC`;
            break;
        case 'price_desc':
            orderClause = useDailySort
                ? `ORDER BY (${minMatchingDailyExpr}) DESC NULLS LAST, u.name ASC, u.id ASC`
                : `ORDER BY (${minMatchingHourlyExpr}) DESC NULLS LAST, u.name ASC, u.id ASC`;
            break;
        case 'newest':
        default: {
            const localMatchOrder = localMatchIdx != null
                ? `(CASE WHEN COALESCE(cp.service_city, u.city) ~* $${localMatchIdx} THEN 0 ELSE 1 END) ASC, `
                : '';
            orderClause = `ORDER BY ${localMatchOrder}cp.updated_at ${dir ?? 'DESC'}, u.created_at ${dir ?? 'DESC'}, u.id ASC`;
            break;
        }
    }
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(50, Math.max(1, params.limit || 20));
    const totalPages = total === 0 ? 1 : Math.ceil(total / limit);
    const hasMore = page < totalPages;
    const offset = (page - 1) * limit;
    dataValues.push(limit, offset);
    const limitParam = `$${nextIdx++}`;
    const offsetParam = `$${nextIdx++}`;
    const dataSql = `
    SELECT
      u.id AS caregiver_id,
      u.name,
      u.photo_url,
      cp.headline,
      cp.professional_role,
      cp.years_of_experience,
      cp.dementia_experience_years,
      cp.has_dementia_training,
      cp.specializations,
      cp.care_capabilities,
      cp.languages_spoken,
      cp.availability_types,
      cp.transportation_mode,
      cp.availability_status,
      cp.schedule_timezone,
      COALESCE(cp.service_city, u.city) AS service_city,
      cp.service_radius_km,
      cp.bio,
      cp.directory_visible_consent,
      (${minMatchingHourlyExpr}) AS matching_hourly_rate_inr,
      (${minMatchingDailyExpr}) AS matching_daily_rate_inr
    ${fromSql}
    ${orderClause}
    LIMIT ${limitParam} OFFSET ${offsetParam}
  `;
    const result = await config_1.default.query(dataSql, dataValues);
    const cgIds = result.rows.map((r) => r.caregiver_id);
    // Batch-load published matching services and availability slots
    const servicesMap = new Map();
    if (cgIds.length > 0) {
        // Load all published, clean services for the returned caregivers
        const svcRes = await config_1.default.query(`SELECT * FROM caregiver_services cs
       WHERE cs.caregiver_id = ANY($1::uuid[])
         AND cs.is_published = TRUE
         AND cs.archived_at IS NULL
         AND COALESCE(cs.publication_review_status, 'APPROVED') IN ('PENDING_AUTO_CHECK', 'APPROVED')
       ORDER BY cs.published_at DESC NULLS LAST, cs.updated_at DESC`, [cgIds]);
        for (const sRow of svcRes.rows) {
            const list = servicesMap.get(sRow.caregiver_id) || [];
            list.push(mapPublicServiceRow(sRow));
            servicesMap.set(sRow.caregiver_id, list);
        }
    }
    const availMap = await fetchAvailabilitySlotsByCaregiverIds(cgIds);
    const caregivers = result.rows.map((row) => {
        const cgServices = servicesMap.get(row.caregiver_id) || [];
        const derivedHourly = row.matching_hourly_rate_inr != null
            ? Number(row.matching_hourly_rate_inr)
            : cgServices.find((s) => s.hourlyRateInr != null)?.hourlyRateInr ?? null;
        const derivedDaily = row.matching_daily_rate_inr != null
            ? Number(row.matching_daily_rate_inr)
            : cgServices.find((s) => s.dailyRateInr != null)?.dailyRateInr ?? null;
        return {
            caregiverId: row.caregiver_id,
            name: row.name,
            photoUrl: row.photo_url || null,
            headline: row.headline || null,
            professionalRole: (0, careTaxonomy_1.normalizeRoleId)(row.professional_role) || null,
            yearsOfExperience: row.years_of_experience || 0,
            dementiaExperienceYears: row.dementia_experience_years || 0,
            hasDementiaTraining: Boolean(row.has_dementia_training),
            specializations: row.specializations || [],
            careCapabilities: row.care_capabilities || [],
            languagesSpoken: row.languages_spoken || [],
            availabilityTypes: row.availability_types || [],
            transportationMode: row.transportation_mode ?? null,
            availabilityStatus: row.availability_status ?? null,
            scheduleTimezone: row.schedule_timezone || 'Asia/Kolkata',
            isBookingSchedule: false,
            serviceCity: row.service_city || null,
            serviceRadiusKm: row.service_radius_km || 10,
            hourlyRateInr: derivedHourly,
            dailyRateInr: derivedDaily,
            bioSummary: row.bio
                ? row.bio.length > 160
                    ? `${row.bio.slice(0, 157)}...`
                    : row.bio
                : null,
            directoryVisibleConsent: Boolean(row.directory_visible_consent),
            qualificationSource: 'SELF_REPORTED',
            services: cgServices,
            availabilitySlots: availMap.get(row.caregiver_id) || [],
        };
    });
    return {
        caregivers,
        pagination: {
            total,
            page,
            limit,
            totalPages,
            hasMore,
        },
    };
}
async function getCaregiverProfileById(caregiverId, user, targetPatientId) {
    await validateDiscoveryAccess(user, targetPatientId);
    const sql = `
    SELECT
      u.id AS caregiver_id,
      u.name,
      u.photo_url,
      cp.headline,
      cp.professional_role,
      cp.years_of_experience,
      cp.dementia_experience_years,
      cp.has_dementia_training,
      cp.specializations,
      cp.care_capabilities,
      cp.languages_spoken,
      cp.availability_types,
      cp.transportation_mode,
      cp.availability_status,
      cp.schedule_timezone,
      COALESCE(cp.service_city, u.city) AS service_city,
      cp.service_radius_km,
      cp.bio,
      cp.qualifications,
      cp.directory_visible_consent,
      cp.updated_at
    FROM users u
    JOIN caregiver_profiles cp ON cp.user_id = u.id
    WHERE u.id = $1
      AND u.role = 'CAREGIVER'
      AND u.is_active = TRUE
      AND u.deleted_at IS NULL
      AND cp.directory_visible_consent = TRUE
      AND cp.availability_status IS DISTINCT FROM 'PAUSED'
      AND COALESCE(cp.publication_review_status, 'ACTIVE') = 'ACTIVE'
      AND EXISTS (
        SELECT 1 FROM caregiver_services cs
        WHERE cs.caregiver_id = u.id
          AND cs.is_published = TRUE
          AND cs.archived_at IS NULL
          AND COALESCE(cs.publication_review_status, 'APPROVED') IN ('PENDING_AUTO_CHECK', 'APPROVED')
      )
  `;
    const result = await config_1.default.query(sql, [caregiverId]);
    if (!result.rows[0]) {
        throw new AppError_1.AppError('NOT_FOUND', 'Caregiver profile not found or not discoverable', 404);
    }
    const row = result.rows[0];
    const [svcRes, availMap] = await Promise.all([
        config_1.default.query(`SELECT * FROM caregiver_services cs
       WHERE cs.caregiver_id = $1
         AND cs.is_published = TRUE
         AND cs.archived_at IS NULL
         AND COALESCE(cs.publication_review_status, 'APPROVED') IN ('PENDING_AUTO_CHECK', 'APPROVED')
       ORDER BY cs.published_at DESC NULLS LAST, cs.updated_at DESC`, [caregiverId]),
        fetchAvailabilitySlotsByCaregiverIds([caregiverId]),
    ]);
    const services = svcRes.rows.map(mapPublicServiceRow);
    const hourlyRateInr = services.find((s) => s.hourlyRateInr != null)?.hourlyRateInr ?? null;
    const dailyRateInr = services.find((s) => s.dailyRateInr != null)?.dailyRateInr ?? null;
    return {
        caregiverId: row.caregiver_id,
        name: row.name,
        photoUrl: row.photo_url || null,
        headline: row.headline || null,
        professionalRole: (0, careTaxonomy_1.normalizeRoleId)(row.professional_role) || null,
        yearsOfExperience: row.years_of_experience || 0,
        dementiaExperienceYears: row.dementia_experience_years || 0,
        hasDementiaTraining: Boolean(row.has_dementia_training),
        specializations: row.specializations || [],
        careCapabilities: row.care_capabilities || [],
        languagesSpoken: row.languages_spoken || [],
        availabilityTypes: row.availability_types || [],
        transportationMode: row.transportation_mode ?? null,
        availabilityStatus: row.availability_status ?? null,
        scheduleTimezone: row.schedule_timezone || 'Asia/Kolkata',
        isBookingSchedule: false,
        serviceCity: row.service_city || null,
        serviceRadiusKm: row.service_radius_km || 10,
        hourlyRateInr,
        dailyRateInr,
        bioSummary: row.bio
            ? row.bio.length > 160
                ? `${row.bio.slice(0, 157)}...`
                : row.bio
            : null,
        fullBio: row.bio || null,
        qualifications: (0, servicesAndAvailability_service_1.sanitizeQualificationsSelfReported)(row.qualifications),
        directoryVisibleConsent: Boolean(row.directory_visible_consent),
        qualificationSource: 'SELF_REPORTED',
        services,
        availabilitySlots: availMap.get(caregiverId) || [],
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
    };
}
//# sourceMappingURL=discovery.service.js.map