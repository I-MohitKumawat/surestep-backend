"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.evaluateCaregiverProfileReadiness = evaluateCaregiverProfileReadiness;
exports.getServiceMissingPublishFields = getServiceMissingPublishFields;
exports.extractHourlyAndDailyRates = extractHourlyAndDailyRates;
exports.mapCaregiverServiceDTO = mapCaregiverServiceDTO;
exports.mapAvailabilitySlotDTO = mapAvailabilitySlotDTO;
exports.listMyServices = listMyServices;
exports.getMyServiceById = getMyServiceById;
exports.createCaregiverService = createCaregiverService;
exports.updateCaregiverService = updateCaregiverService;
exports.publishCaregiverService = publishCaregiverService;
exports.archiveCaregiverService = archiveCaregiverService;
exports.getCaregiverAvailability = getCaregiverAvailability;
exports.putCaregiverAvailability = putCaregiverAvailability;
exports.sanitizeQualificationsSelfReported = sanitizeQualificationsSelfReported;
exports.mapSelfCaregiverUserRow = mapSelfCaregiverUserRow;
const config_1 = __importDefault(require("../../db/config"));
const AppError_1 = require("../../shared/errors/AppError");
const careTaxonomy_1 = require("../../shared/constants/careTaxonomy");
const languages_1 = require("../../shared/constants/languages");
const marketplace_types_1 = require("./marketplace.types");
const publicationSafety_1 = require("./publicationSafety");
const MAX_ACTIVE_SERVICES_PER_CAREGIVER = 10;
function evaluateCaregiverProfileReadiness(userRow, profileRow, publishedServicesCount) {
    const missing = [];
    if (!userRow?.name || userRow.name.trim().length < 2) {
        missing.push('NAME');
    }
    if (!profileRow?.professional_role || String(profileRow.professional_role).trim().length === 0) {
        missing.push('PROFESSIONAL_ROLE');
    }
    if (!profileRow?.bio || String(profileRow.bio).trim().length < 20) {
        missing.push('BIO_MIN_20_CHARS');
    }
    const effectiveCity = profileRow?.service_city || userRow?.city;
    if (!effectiveCity || String(effectiveCity).trim().length === 0) {
        missing.push('SERVICE_CITY');
    }
    if (!Array.isArray(profileRow?.languages_spoken) || profileRow.languages_spoken.length === 0) {
        missing.push('LANGUAGES_SPOKEN');
    }
    const profileComplete = missing.length === 0;
    if (!profileRow?.directory_visible_consent) {
        missing.push('DIRECTORY_CONSENT');
    }
    if (profileRow?.availability_status === 'PAUSED') {
        missing.push('AVAILABILITY_PAUSED');
    }
    if (profileRow?.publication_review_status && profileRow.publication_review_status !== 'ACTIVE') {
        missing.push('PUBLICATION_REVIEW_PENDING');
    }
    if (publishedServicesCount < 1) {
        missing.push('PUBLISHED_SERVICE');
    }
    const isEligibleForDirectory = profileComplete &&
        Boolean(userRow?.is_active !== false && !userRow?.deleted_at) &&
        Boolean(profileRow?.directory_visible_consent) &&
        profileRow?.availability_status !== 'PAUSED' &&
        (profileRow?.publication_review_status ?? 'ACTIVE') === 'ACTIVE' &&
        publishedServicesCount >= 1;
    return {
        isEligibleForDirectory,
        profileComplete,
        hasPublishedService: publishedServicesCount >= 1,
        publishedServicesCount,
        missingRequirements: missing,
    };
}
function getServiceMissingPublishFields(row) {
    const missing = [];
    if (!row.title || String(row.title).trim().length < 4)
        missing.push('title');
    if (!row.service_role || String(row.service_role).trim().length === 0)
        missing.push('serviceRole');
    if (!row.summary || String(row.summary).trim().length < 15)
        missing.push('summary');
    if (!Array.isArray(row.capabilities) || row.capabilities.length === 0)
        missing.push('capabilities');
    if (!Array.isArray(row.schedule_types) || row.schedule_types.length === 0)
        missing.push('scheduleTypes');
    if (!Array.isArray(row.supported_shifts) || row.supported_shifts.length === 0)
        missing.push('supportedShifts');
    if (!row.rate_type || row.rate_amount_inr == null || Number(row.rate_amount_inr) <= 0) {
        missing.push('rate');
    }
    if (!row.service_city || String(row.service_city).trim().length === 0)
        missing.push('serviceCity');
    if (row.service_radius_km == null || Number(row.service_radius_km) < 1 || Number(row.service_radius_km) > 200) {
        missing.push('serviceRadiusKm');
    }
    return missing;
}
function extractHourlyAndDailyRates(row) {
    let hourlyRateInr = null;
    let dailyRateInr = null;
    if (row.rate_type === 'HOURLY' && row.rate_amount_inr != null) {
        hourlyRateInr = Number(row.rate_amount_inr);
    }
    else if (row.rate_type === 'DAILY' && row.rate_amount_inr != null) {
        dailyRateInr = Number(row.rate_amount_inr);
    }
    if (row.secondary_rate_type === 'HOURLY' && row.secondary_rate_amount_inr != null) {
        hourlyRateInr = Number(row.secondary_rate_amount_inr);
    }
    else if (row.secondary_rate_type === 'DAILY' && row.secondary_rate_amount_inr != null) {
        dailyRateInr = Number(row.secondary_rate_amount_inr);
    }
    return { hourlyRateInr, dailyRateInr };
}
function mapCaregiverServiceDTO(row) {
    const { hourlyRateInr, dailyRateInr } = extractHourlyAndDailyRates(row);
    const missingPublishFields = getServiceMissingPublishFields(row);
    return {
        id: row.id,
        caregiverId: row.caregiver_id,
        title: row.title ?? null,
        serviceRole: row.service_role ? ((0, careTaxonomy_1.normalizeRoleId)(row.service_role) ?? row.service_role) : null,
        summary: row.summary ?? null,
        capabilities: row.capabilities || [],
        specializations: row.specializations || [],
        scheduleTypes: row.schedule_types || [],
        supportedShifts: row.supported_shifts || [],
        rateType: row.rate_type ?? null,
        rateAmountInr: row.rate_amount_inr != null ? Number(row.rate_amount_inr) : null,
        secondaryRateType: row.secondary_rate_type ?? null,
        secondaryRateAmountInr: row.secondary_rate_amount_inr != null ? Number(row.secondary_rate_amount_inr) : null,
        hourlyRateInr,
        dailyRateInr,
        serviceCity: row.service_city ?? null,
        serviceRadiusKm: row.service_radius_km != null ? Number(row.service_radius_km) : null,
        isPublished: Boolean(row.is_published),
        publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
        publicationReviewStatus: row.publication_review_status || 'PENDING_AUTO_CHECK',
        archivedAt: row.archived_at ? new Date(row.archived_at).toISOString() : null,
        isReadyToPublish: missingPublishFields.length === 0,
        missingPublishFields,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
    };
}
function mapAvailabilitySlotDTO(row) {
    return {
        id: row.id,
        dayOfWeek: Number(row.day_of_week),
        shiftCode: row.shift_code,
        startTimeLocal: row.start_time_local ?? null,
        endTimeLocal: row.end_time_local ?? null,
        spansMidnight: Boolean(row.spans_midnight),
        timezone: row.timezone || 'Asia/Kolkata',
        isActive: Boolean(row.is_active),
    };
}
async function assertCaregiverCanPublishService(dbClient, caregiverId, candidateRow) {
    if (candidateRow.archived_at) {
        throw new AppError_1.AppError('SERVICE_ARCHIVED', 'Archived services cannot be published', 409);
    }
    if (candidateRow.publication_review_status && ['UNDER_REVIEW', 'SUSPENDED'].includes(candidateRow.publication_review_status)) {
        throw new AppError_1.AppError('LISTING_UNDER_REVIEW', 'This listing is currently under safety review and cannot be published', 403);
    }
    const profRes = await dbClient.query(`SELECT cp.*, u.name, u.city, u.is_active, u.deleted_at, u.preferred_language
     FROM users u
     LEFT JOIN caregiver_profiles cp ON cp.user_id = u.id
     WHERE u.id = $1 AND u.role = 'CAREGIVER'`, [caregiverId]);
    const prof = profRes.rows[0];
    if (!prof || !prof.is_active || prof.deleted_at) {
        throw new AppError_1.AppError('FORBIDDEN', 'Caregiver account is inactive or unavailable', 403);
    }
    if (prof.publication_review_status && prof.publication_review_status !== 'ACTIVE') {
        throw new AppError_1.AppError('PROFILE_UNDER_REVIEW', 'Your caregiver profile is currently under review and cannot publish listings', 403);
    }
    if (!prof.directory_visible_consent) {
        throw new AppError_1.AppError('CONSENT_REQUIRED', 'Enable explicit directory visibility consent before publishing a service listing', 409);
    }
    // Check identity fields are complete before publishing a public service
    const readiness = evaluateCaregiverProfileReadiness({ name: prof.name, city: prof.city, is_active: prof.is_active, deleted_at: prof.deleted_at }, prof, 1);
    if (!readiness.profileComplete) {
        throw new AppError_1.AppError('INCOMPLETE_DISCOVERY_PROFILE', `Complete your caregiver profile before publishing services: ${readiness.missingRequirements.filter((m) => ['NAME', 'PROFESSIONAL_ROLE', 'BIO_MIN_20_CHARS', 'SERVICE_CITY', 'LANGUAGES_SPOKEN'].includes(m)).join(', ')}`, 422);
    }
    const missingFields = getServiceMissingPublishFields(candidateRow);
    if (missingFields.length > 0) {
        throw new AppError_1.AppError('INCOMPLETE_SERVICE_LISTING', `Service listing is missing required publishing fields: ${missingFields.join(', ')}`, 422);
    }
    (0, publicationSafety_1.scanPublicTextForViolations)(candidateRow.title, 'title', 'SERVICE');
    (0, publicationSafety_1.scanPublicTextForViolations)(candidateRow.summary, 'summary', 'SERVICE');
    (0, publicationSafety_1.scanPublicTextForViolations)(candidateRow.service_city, 'serviceCity', 'SERVICE');
}
// ─── Services CRUD / Publish / Archive ────────────────────────────────────────
async function listMyServices(caregiverId, includeArchived = false) {
    const sql = `
    SELECT *
    FROM caregiver_services
    WHERE caregiver_id = $1
      ${includeArchived ? '' : 'AND archived_at IS NULL'}
    ORDER BY is_published DESC, updated_at DESC, created_at DESC
  `;
    const result = await config_1.default.query(sql, [caregiverId]);
    return result.rows.map(mapCaregiverServiceDTO);
}
async function getMyServiceById(caregiverId, serviceId) {
    const result = await config_1.default.query(`SELECT * FROM caregiver_services WHERE id = $1 AND caregiver_id = $2`, [serviceId, caregiverId]);
    if (!result.rows[0]) {
        throw new AppError_1.AppError('NOT_FOUND', 'Service listing not found', 404);
    }
    return mapCaregiverServiceDTO(result.rows[0]);
}
async function createCaregiverService(caregiverId, rawBody) {
    const parsed = marketplace_types_1.CaregiverServiceCreateSchema.parse(rawBody ?? {});
    const serviceRole = (0, marketplace_types_1.validateRoleStrict)(parsed.serviceRole);
    const { capabilities, specializations, supportedShifts } = (0, marketplace_types_1.validateServiceArrays)(parsed);
    if (parsed.title)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.title, 'title', 'SERVICE');
    if (parsed.summary)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.summary, 'summary', 'SERVICE');
    if (parsed.serviceCity)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.serviceCity, 'serviceCity', 'SERVICE');
    const wantPublish = parsed.isPublished === true;
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        // Serialize concurrent creates per caregiver using row-level lock on caregiver_profiles
        await client.query(`INSERT INTO caregiver_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [caregiverId]);
        await client.query(`SELECT user_id FROM caregiver_profiles WHERE user_id = $1 FOR UPDATE`, [caregiverId]);
        const countRes = await client.query(`SELECT COUNT(*)::int AS active_count
       FROM caregiver_services
       WHERE caregiver_id = $1 AND archived_at IS NULL`, [caregiverId]);
        if ((countRes.rows[0]?.active_count ?? 0) >= MAX_ACTIVE_SERVICES_PER_CAREGIVER) {
            throw new AppError_1.AppError('MAX_SERVICES_EXCEEDED', `You can have at most ${MAX_ACTIVE_SERVICES_PER_CAREGIVER} active service listings`, 422);
        }
        const candidateRow = {
            title: parsed.title ?? null,
            service_role: serviceRole,
            summary: parsed.summary ?? null,
            capabilities: capabilities ?? [],
            specializations: specializations ?? [],
            schedule_types: parsed.scheduleTypes ?? [],
            supported_shifts: supportedShifts ?? [],
            rate_type: parsed.rateType ?? null,
            rate_amount_inr: parsed.rateAmountInr ?? null,
            secondary_rate_type: parsed.secondaryRateType ?? null,
            secondary_rate_amount_inr: parsed.secondaryRateAmountInr ?? null,
            service_city: parsed.serviceCity ?? null,
            service_radius_km: parsed.serviceRadiusKm ?? null,
            archived_at: null,
            publication_review_status: 'PENDING_AUTO_CHECK',
        };
        if (wantPublish) {
            await assertCaregiverCanPublishService(client, caregiverId, candidateRow);
        }
        const insertRes = await client.query(`INSERT INTO caregiver_services (
         caregiver_id, title, service_role, summary,
         capabilities, specializations, schedule_types, supported_shifts,
         rate_type, rate_amount_inr, secondary_rate_type, secondary_rate_amount_inr,
         service_city, service_radius_km, is_published, published_at, publication_review_status
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING *`, [
            caregiverId,
            candidateRow.title,
            candidateRow.service_role,
            candidateRow.summary,
            candidateRow.capabilities,
            candidateRow.specializations,
            candidateRow.schedule_types,
            candidateRow.supported_shifts,
            candidateRow.rate_type,
            candidateRow.rate_amount_inr,
            candidateRow.secondary_rate_type,
            candidateRow.secondary_rate_amount_inr,
            candidateRow.service_city,
            candidateRow.service_radius_km,
            wantPublish,
            wantPublish ? new Date() : null,
            wantPublish ? 'APPROVED' : 'PENDING_AUTO_CHECK',
        ]);
        await client.query('COMMIT');
        return mapCaregiverServiceDTO(insertRes.rows[0]);
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}
async function updateCaregiverService(caregiverId, serviceId, rawBody) {
    const parsed = marketplace_types_1.CaregiverServiceUpdateSchema.parse(rawBody ?? {});
    const { capabilities, specializations, supportedShifts } = (0, marketplace_types_1.validateServiceArrays)(parsed);
    if (parsed.title)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.title, 'title', 'SERVICE');
    if (parsed.summary)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.summary, 'summary', 'SERVICE');
    if (parsed.serviceCity)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.serviceCity, 'serviceCity', 'SERVICE');
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        const existingRes = await client.query(`SELECT * FROM caregiver_services WHERE id = $1 FOR UPDATE`, [serviceId]);
        const existing = existingRes.rows[0];
        if (!existing) {
            throw new AppError_1.AppError('NOT_FOUND', 'Service listing not found', 404);
        }
        if (existing.caregiver_id !== caregiverId) {
            throw new AppError_1.AppError('FORBIDDEN', 'You can only update your own service listings', 403);
        }
        if (existing.archived_at) {
            throw new AppError_1.AppError('SERVICE_ARCHIVED', 'Archived service listings cannot be edited', 409);
        }
        const nextRole = parsed.serviceRole !== undefined ? (0, marketplace_types_1.validateRoleStrict)(parsed.serviceRole) : existing.service_role;
        const nextRateType = parsed.rateType !== undefined ? parsed.rateType : existing.rate_type;
        const nextRateAmt = parsed.rateAmountInr !== undefined
            ? parsed.rateAmountInr
            : existing.rate_amount_inr != null
                ? Number(existing.rate_amount_inr)
                : null;
        const nextSecType = parsed.secondaryRateType !== undefined ? parsed.secondaryRateType : existing.secondary_rate_type;
        const nextSecAmt = parsed.secondaryRateAmountInr !== undefined
            ? parsed.secondaryRateAmountInr
            : existing.secondary_rate_amount_inr != null
                ? Number(existing.secondary_rate_amount_inr)
                : null;
        if ((nextRateType != null) !== (nextRateAmt != null)) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'rateType and rateAmountInr must both be set or both null', 422);
        }
        if ((nextSecType != null) !== (nextSecAmt != null)) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'secondaryRateType and secondaryRateAmountInr must both be set or both null', 422);
        }
        if (nextSecType != null && (nextRateType == null || nextSecType === nextRateType)) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'secondaryRateType must differ from primary rateType and primary rateType must be set', 422);
        }
        const nextPublished = parsed.isPublished !== undefined ? parsed.isPublished : Boolean(existing.is_published);
        const merged = {
            ...existing,
            title: parsed.title !== undefined ? parsed.title : existing.title,
            service_role: nextRole,
            summary: parsed.summary !== undefined ? parsed.summary : existing.summary,
            capabilities: capabilities !== undefined ? capabilities : existing.capabilities,
            specializations: specializations !== undefined ? specializations : existing.specializations,
            schedule_types: parsed.scheduleTypes !== undefined ? parsed.scheduleTypes : existing.schedule_types,
            supported_shifts: supportedShifts !== undefined ? supportedShifts : existing.supported_shifts,
            rate_type: nextRateType,
            rate_amount_inr: nextRateAmt,
            secondary_rate_type: nextSecType,
            secondary_rate_amount_inr: nextSecAmt,
            service_city: parsed.serviceCity !== undefined ? parsed.serviceCity : existing.service_city,
            service_radius_km: parsed.serviceRadiusKm !== undefined ? parsed.serviceRadiusKm : existing.service_radius_km,
            is_published: nextPublished,
        };
        if (nextPublished) {
            await assertCaregiverCanPublishService(client, caregiverId, merged);
        }
        const updateRes = await client.query(`UPDATE caregiver_services
       SET title = $1,
           service_role = $2,
           summary = $3,
           capabilities = $4,
           specializations = $5,
           schedule_types = $6,
           supported_shifts = $7,
           rate_type = $8,
           rate_amount_inr = $9,
           secondary_rate_type = $10,
           secondary_rate_amount_inr = $11,
           service_city = $12,
           service_radius_km = $13,
           is_published = $14::boolean,
           published_at = CASE WHEN $14::boolean = TRUE THEN COALESCE(published_at, NOW()) ELSE published_at END,
           publication_review_status = CASE
             WHEN publication_review_status IN ('UNDER_REVIEW', 'SUSPENDED') THEN publication_review_status
             WHEN $14::boolean = TRUE THEN 'APPROVED'
             ELSE publication_review_status
           END,
           updated_at = NOW()
       WHERE id = $15 AND caregiver_id = $16
       RETURNING *`, [
            merged.title,
            merged.service_role,
            merged.summary,
            merged.capabilities,
            merged.specializations,
            merged.schedule_types,
            merged.supported_shifts,
            merged.rate_type,
            merged.rate_amount_inr,
            merged.secondary_rate_type,
            merged.secondary_rate_amount_inr,
            merged.service_city,
            merged.service_radius_km,
            merged.is_published,
            serviceId,
            caregiverId,
        ]);
        await client.query('COMMIT');
        return mapCaregiverServiceDTO(updateRes.rows[0]);
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}
async function publishCaregiverService(caregiverId, serviceId, rawBody) {
    const { isPublished } = marketplace_types_1.CaregiverServicePublishSchema.parse(rawBody ?? {});
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        const existingRes = await client.query(`SELECT * FROM caregiver_services WHERE id = $1 FOR UPDATE`, [serviceId]);
        const existing = existingRes.rows[0];
        if (!existing) {
            throw new AppError_1.AppError('NOT_FOUND', 'Service listing not found', 404);
        }
        if (existing.caregiver_id !== caregiverId) {
            throw new AppError_1.AppError('FORBIDDEN', 'You can only manage your own service listings', 403);
        }
        if (isPublished) {
            await assertCaregiverCanPublishService(client, caregiverId, existing);
        }
        const updateRes = await client.query(`UPDATE caregiver_services
       SET is_published = $1::boolean,
           published_at = CASE WHEN $1::boolean = TRUE THEN COALESCE(published_at, NOW()) ELSE published_at END,
           publication_review_status = CASE
             WHEN publication_review_status IN ('UNDER_REVIEW', 'SUSPENDED') THEN publication_review_status
             WHEN $1::boolean = TRUE THEN 'APPROVED'
             ELSE publication_review_status
           END,
           updated_at = NOW()
       WHERE id = $2 AND caregiver_id = $3
       RETURNING *`, [isPublished, serviceId, caregiverId]);
        await client.query('COMMIT');
        return mapCaregiverServiceDTO(updateRes.rows[0]);
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}
async function archiveCaregiverService(caregiverId, serviceId) {
    const existingRes = await config_1.default.query(`SELECT id, caregiver_id, archived_at FROM caregiver_services WHERE id = $1`, [serviceId]);
    const existing = existingRes.rows[0];
    if (!existing) {
        throw new AppError_1.AppError('NOT_FOUND', 'Service listing not found', 404);
    }
    if (existing.caregiver_id !== caregiverId) {
        throw new AppError_1.AppError('FORBIDDEN', 'You can only archive your own service listings', 403);
    }
    if (!existing.archived_at) {
        await config_1.default.query(`UPDATE caregiver_services
       SET archived_at = NOW(), is_published = FALSE, updated_at = NOW()
       WHERE id = $1 AND caregiver_id = $2`, [serviceId, caregiverId]);
    }
    return { archived: true, serviceId };
}
// ─── Structured Weekly Availability ──────────────────────────────────────────
async function getCaregiverAvailability(caregiverId) {
    const [profRes, slotsRes] = await Promise.all([
        config_1.default.query(`SELECT availability_status, schedule_timezone FROM caregiver_profiles WHERE user_id = $1`, [caregiverId]),
        config_1.default.query(`SELECT * FROM caregiver_availability_slots
       WHERE caregiver_id = $1
       ORDER BY day_of_week ASC, start_time_local ASC NULLS FIRST, shift_code ASC`, [caregiverId]),
    ]);
    const prof = profRes.rows[0];
    return {
        availabilityStatus: prof?.availability_status ?? null,
        scheduleTimezone: prof?.schedule_timezone || 'Asia/Kolkata',
        isBookingSchedule: false,
        slots: slotsRes.rows.map(mapAvailabilitySlotDTO),
    };
}
async function putCaregiverAvailability(caregiverId, rawBody) {
    const parsed = marketplace_types_1.PutAvailabilitySchema.parse(rawBody ?? {});
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO caregiver_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [caregiverId]);
        const profRes = await client.query(`SELECT availability_status, schedule_timezone FROM caregiver_profiles WHERE user_id = $1 FOR UPDATE`, [caregiverId]);
        const currentProf = profRes.rows[0];
        const targetTz = (0, publicationSafety_1.assertValidTimezone)(parsed.scheduleTimezone || currentProf?.schedule_timezone || 'Asia/Kolkata');
        const { timezone, slots } = (0, publicationSafety_1.validateAndNormalizeAvailabilitySlots)(parsed.slots, targetTz);
        await client.query(`DELETE FROM caregiver_availability_slots WHERE caregiver_id = $1`, [caregiverId]);
        for (const slot of slots) {
            await client.query(`INSERT INTO caregiver_availability_slots (
           caregiver_id, day_of_week, shift_code, start_time_local, end_time_local,
           spans_midnight, timezone, is_active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
                caregiverId,
                slot.dayOfWeek,
                slot.shiftCode,
                slot.startTimeLocal,
                slot.endTimeLocal,
                slot.spansMidnight,
                timezone,
                slot.isActive,
            ]);
        }
        const distinctActiveShifts = Array.from(new Set(slots.filter((s) => s.isActive).map((s) => s.shiftCode)));
        const nextAvailabilityStatus = parsed.availabilityStatus !== undefined ? parsed.availabilityStatus : currentProf?.availability_status ?? null;
        await client.query(`UPDATE caregiver_profiles
       SET schedule_timezone = $2,
           availability_status = $3,
           availability_types = $4,
           updated_at = NOW()
       WHERE user_id = $1`, [caregiverId, timezone, nextAvailabilityStatus, distinctActiveShifts]);
        const refreshedSlots = await client.query(`SELECT * FROM caregiver_availability_slots
       WHERE caregiver_id = $1
       ORDER BY day_of_week ASC, start_time_local ASC NULLS FIRST, shift_code ASC`, [caregiverId]);
        await client.query('COMMIT');
        return {
            availabilityStatus: nextAvailabilityStatus,
            scheduleTimezone: timezone,
            isBookingSchedule: false,
            slots: refreshedSlots.rows.map(mapAvailabilitySlotDTO),
        };
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}
function sanitizeQualificationsSelfReported(raw) {
    if (!Array.isArray(raw))
        return [];
    return raw.map((q) => {
        if (typeof q === 'string') {
            return { title: q, credentialSource: 'SELF_REPORTED', verified: false };
        }
        if (q && typeof q === 'object') {
            const { verified: _v, isVerified: _iv, ...rest } = q;
            const title = rest.title || rest.name || 'Qualification';
            return { ...rest, title, credentialSource: 'SELF_REPORTED', verified: false };
        }
        return { title: String(q), credentialSource: 'SELF_REPORTED', verified: false };
    });
}
function mapSelfCaregiverUserRow(row) {
    return {
        user_id: row.user_id,
        userId: row.user_id,
        name: row.name,
        photo_url: row.photo_url || null,
        photoUrl: row.photo_url || null,
        city: row.service_city || row.city || null,
        preferred_language: (0, languages_1.resolvePreferredLanguage)(row.preferred_language),
        preferredLanguage: (0, languages_1.resolvePreferredLanguage)(row.preferred_language),
        headline: row.headline || null,
        professional_role: row.professional_role ? (0, careTaxonomy_1.normalizeRoleId)(row.professional_role) : null,
        professionalRole: row.professional_role ? (0, careTaxonomy_1.normalizeRoleId)(row.professional_role) : null,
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
        max_patients: row.max_patients ?? 3,
        maxPatients: row.max_patients ?? 3,
        hourly_rate: row.hourly_rate != null ? parseFloat(row.hourly_rate) : null,
        hourlyRate: row.hourly_rate != null ? parseFloat(row.hourly_rate) : null,
        daily_rate: row.daily_rate != null ? parseFloat(row.daily_rate) : null,
        dailyRate: row.daily_rate != null ? parseFloat(row.daily_rate) : null,
        bio: row.bio || null,
        aboutMe: row.bio || null,
        directory_visible_consent: Boolean(row.directory_visible_consent),
        directoryVisibleConsent: Boolean(row.directory_visible_consent),
        directory_consent_at: row.directory_consent_at ? new Date(row.directory_consent_at).toISOString() : null,
        directoryConsentAt: row.directory_consent_at ? new Date(row.directory_consent_at).toISOString() : null,
        publication_review_status: row.publication_review_status || 'ACTIVE',
        qualification_source: 'SELF_REPORTED',
        updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
    };
}
//# sourceMappingURL=servicesAndAvailability.service.js.map