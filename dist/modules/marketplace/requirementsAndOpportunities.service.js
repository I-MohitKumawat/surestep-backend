"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ACTIVE_PUBLIC_REQUIREMENT_SQL = void 0;
exports.getRequirementMissingPublishFields = getRequirementMissingPublishFields;
exports.mapCareRequirementOwnerDTO = mapCareRequirementOwnerDTO;
exports.mapOpportunityPublicDTO = mapOpportunityPublicDTO;
exports.createCareRequirement = createCareRequirement;
exports.listMyCareRequirements = listMyCareRequirements;
exports.getMyCareRequirementById = getMyCareRequirementById;
exports.updateCareRequirement = updateCareRequirement;
exports.publishCareRequirement = publishCareRequirement;
exports.pauseCareRequirement = pauseCareRequirement;
exports.closeCareRequirement = closeCareRequirement;
exports.searchOpportunities = searchOpportunities;
exports.getOpportunityById = getOpportunityById;
exports.listSavedOpportunities = listSavedOpportunities;
exports.saveOpportunity = saveOpportunity;
exports.removeSavedOpportunity = removeSavedOpportunity;
exports.createMarketplaceReport = createMarketplaceReport;
const config_1 = __importDefault(require("../../db/config"));
const AppError_1 = require("../../shared/errors/AppError");
const careTaxonomy_1 = require("../../shared/constants/careTaxonomy");
const cityNormalizer_1 = require("../discovery/cityNormalizer");
const marketplace_types_1 = require("./marketplace.types");
const publicationSafety_1 = require("./publicationSafety");
const MAX_ACTIVE_REQUIREMENTS_PER_PATIENT = 5;
const AUTO_REVIEW_REPORT_THRESHOLD = 3;
/**
 * Shared live SQL predicate ensuring an opportunity is:
 *  - OPEN with explicit public_visibility_consent = TRUE
 *  - Clean under publication review
 *  - Linked to an active, non-deleted PATIENT and active poster
 *  - Still backed by valid authority (self can_find_caregivers=TRUE OR active non-terminated Circle with Owner/Search permission)
 */
exports.ACTIVE_PUBLIC_REQUIREMENT_SQL = `
  req.status = 'OPEN'
  AND req.public_visibility_consent = TRUE
  AND req.publication_review_status IN ('PENDING_AUTO_CHECK', 'APPROVED')
  AND pat.role = 'PATIENT'
  AND pat.is_active = TRUE
  AND pat.deleted_at IS NULL
  AND poster.is_active = TRUE
  AND poster.deleted_at IS NULL
  AND (
    (
      req.posted_by = req.patient_id
      AND COALESCE(pp.can_find_caregivers, pp.onboarding_source <> 'FAMILY', FALSE) = TRUE
      AND (
        req.circle_id IS NULL
        OR EXISTS (
          SELECT 1
          FROM patient_circle_associations pca_self
          JOIN care_circles cc_self ON cc_self.id = pca_self.circle_id AND cc_self.terminated_at IS NULL
          WHERE pca_self.circle_id = req.circle_id
            AND pca_self.patient_id = req.patient_id
        )
      )
    )
    OR (
      req.posted_by <> req.patient_id
      AND req.circle_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM patient_circle_associations pca_fam
        JOIN care_circles cc_fam ON cc_fam.id = pca_fam.circle_id AND cc_fam.terminated_at IS NULL
        WHERE pca_fam.circle_id = req.circle_id
          AND pca_fam.patient_id = req.patient_id
          AND (
            cc_fam.owner_id = req.posted_by
            OR EXISTS (
              SELECT 1
              FROM care_circle_members ccm_fam
              JOIN circle_permissions cp_fam ON cp_fam.member_id = ccm_fam.id
              WHERE ccm_fam.circle_id = cc_fam.id
                AND ccm_fam.user_id = req.posted_by
                AND cp_fam.permission_name = 'Search/Request Caregivers'
            )
          )
      )
    )
  )
`;
function formatDateOnly(val) {
    if (!val)
        return null;
    if (val instanceof Date)
        return val.toISOString().split('T')[0];
    return String(val).split('T')[0];
}
function getRequirementMissingPublishFields(row) {
    const missing = [];
    if (!row.title || String(row.title).trim().length < 4)
        missing.push('title');
    if (!row.care_summary || String(row.care_summary).trim().length < 15)
        missing.push('careSummary');
    if (!row.city || String(row.city).trim().length === 0)
        missing.push('city');
    if (!row.schedule_type)
        missing.push('scheduleType');
    if (!Array.isArray(row.required_capabilities) || row.required_capabilities.length === 0) {
        missing.push('requiredCapabilities');
    }
    if (!row.budget_type || row.budget_max_inr == null || Number(row.budget_max_inr) <= 0) {
        missing.push('budget');
    }
    if (!row.public_visibility_consent) {
        missing.push('publicVisibilityConsent');
    }
    if (row.schedule_type === 'RECURRING') {
        if (!Array.isArray(row.requested_shifts) || row.requested_shifts.length === 0) {
            missing.push('requestedShifts');
        }
        if (!Array.isArray(row.days_of_week) || row.days_of_week.length === 0) {
            missing.push('daysOfWeek');
        }
    }
    else if (row.schedule_type === 'DATE_RANGE') {
        if (!Array.isArray(row.requested_shifts) || row.requested_shifts.length === 0) {
            missing.push('requestedShifts');
        }
        if (!row.start_date)
            missing.push('startDate');
        if (!row.end_date)
            missing.push('endDate');
    }
    else if (row.schedule_type === 'ONE_TIME') {
        if (!Array.isArray(row.requested_shifts) || row.requested_shifts.length === 0) {
            missing.push('requestedShifts');
        }
        if (!row.start_date)
            missing.push('startDate');
    }
    return Array.from(new Set(missing));
}
function mapCareRequirementOwnerDTO(row) {
    const missingPublishFields = getRequirementMissingPublishFields(row);
    return {
        id: row.id,
        patientId: row.patient_id,
        circleId: row.circle_id ?? null,
        postedBy: row.posted_by,
        title: row.title ?? null,
        careSummary: row.care_summary ?? null,
        city: row.city ?? null,
        generalArea: row.general_area ?? null,
        preferredRole: row.preferred_role ? ((0, careTaxonomy_1.normalizeRoleId)(row.preferred_role) ?? row.preferred_role) : null,
        dementiaExperienceRequired: Boolean(row.dementia_experience_required),
        supportNeeds: row.support_needs || [],
        scheduleType: row.schedule_type ?? null,
        requestedShifts: row.requested_shifts ?? null,
        daysOfWeek: row.days_of_week ?? null,
        startDate: formatDateOnly(row.start_date),
        endDate: formatDateOnly(row.end_date),
        scheduleTimezone: row.schedule_timezone || 'Asia/Kolkata',
        requiredCapabilities: row.required_capabilities || [],
        preferredLanguages: row.preferred_languages || [],
        budgetType: row.budget_type ?? null,
        budgetMinInr: row.budget_min_inr != null ? Number(row.budget_min_inr) : null,
        budgetMaxInr: row.budget_max_inr != null ? Number(row.budget_max_inr) : null,
        status: row.status,
        publicVisibilityConsent: Boolean(row.public_visibility_consent),
        consentGrantedAt: row.consent_granted_at ? new Date(row.consent_granted_at).toISOString() : null,
        publicationReviewStatus: row.publication_review_status || 'PENDING_AUTO_CHECK',
        closedReason: row.closed_reason ?? null,
        closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
        isReadyToPublish: missingPublishFields.length === 0,
        missingPublishFields,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
    };
}
function mapOpportunityPublicDTO(row) {
    return {
        requirementId: row.id,
        title: row.title,
        careSummary: row.care_summary,
        city: row.city,
        generalArea: row.general_area ?? null,
        preferredRole: row.preferred_role ? ((0, careTaxonomy_1.normalizeRoleId)(row.preferred_role) ?? row.preferred_role) : null,
        dementiaExperienceRequired: Boolean(row.dementia_experience_required),
        supportNeeds: row.support_needs || [],
        scheduleType: row.schedule_type,
        requestedShifts: row.requested_shifts ?? null,
        daysOfWeek: row.days_of_week ?? null,
        startDate: formatDateOnly(row.start_date),
        endDate: formatDateOnly(row.end_date),
        scheduleTimezone: row.schedule_timezone || 'Asia/Kolkata',
        requiredCapabilities: row.required_capabilities || [],
        preferredLanguages: row.preferred_languages || [],
        budgetType: row.budget_type,
        budgetMinInr: row.budget_min_inr != null ? Number(row.budget_min_inr) : null,
        budgetMaxInr: Number(row.budget_max_inr),
        status: 'OPEN',
        requesterDisplayLabel: row.posted_by === row.patient_id ? 'Care Seeker' : 'Family Care Circle',
        isSaved: Boolean(row.is_saved),
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
    };
}
async function resolveRequirementActorContext(user, requestedPatientId, options = {}) {
    if (user.role === 'CAREGIVER') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Caregivers cannot create or manage care requirements', 403);
    }
    if (user.role === 'PATIENT') {
        if (requestedPatientId && requestedPatientId !== user.id) {
            throw new AppError_1.AppError('TARGET_PATIENT_UNAUTHORIZED', 'Patients can only manage their own care requirements', 403);
        }
        const [profRes, circleRes] = await Promise.all([
            config_1.default.query(`SELECT onboarding_source, can_find_caregivers FROM patient_profiles WHERE user_id = $1`, [user.id]),
            config_1.default.query(`SELECT pca.circle_id
         FROM patient_circle_associations pca
         JOIN care_circles cc ON cc.id = pca.circle_id AND cc.terminated_at IS NULL
         WHERE pca.patient_id = $1
         LIMIT 1`, [user.id]),
        ]);
        const prof = profRes.rows[0];
        const canFind = prof
            ? (prof.can_find_caregivers !== undefined && prof.can_find_caregivers !== null
                ? Boolean(prof.can_find_caregivers)
                : prof.onboarding_source !== 'FAMILY')
            : false;
        if (!canFind) {
            if (options.allowAssistedReadOnly) {
                return {
                    patientId: user.id,
                    circleId: circleRes.rows[0]?.circle_id ?? null,
                    canManage: false,
                    isAssistedReadOnly: true,
                };
            }
            throw new AppError_1.AppError('DISCOVERY_MANAGED_BY_FAMILY', 'Care discovery and recruitment are managed by your care circle.', 403);
        }
        return {
            patientId: user.id,
            circleId: circleRes.rows[0]?.circle_id ?? null,
            canManage: true,
            isAssistedReadOnly: false,
        };
    }
    // FAMILY role
    let targetPatientId = requestedPatientId;
    if (!targetPatientId) {
        const associatedRes = await config_1.default.query(`SELECT pca.patient_id
       FROM patient_circle_associations pca
       JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
       WHERE c.owner_id = $1
          OR EXISTS (
            SELECT 1 FROM care_circle_members m WHERE m.circle_id = c.id AND m.user_id = $1
          )
       ORDER BY (c.owner_id = $1) DESC, pca.associated_at DESC`, [user.id]);
        if (associatedRes.rows.length === 0) {
            throw new AppError_1.AppError('TARGET_PATIENT_UNAUTHORIZED', 'No active patient Care Circle found for your account', 403);
        }
        if (associatedRes.rows.length > 1) {
            throw new AppError_1.AppError('TARGET_PATIENT_REQUIRED', 'patientId is required when managing multiple patients', 422);
        }
        targetPatientId = associatedRes.rows[0].patient_id;
    }
    const circleCheck = await config_1.default.query(`SELECT pca.circle_id, c.owner_id
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id AND c.terminated_at IS NULL
     WHERE pca.patient_id = $1`, [targetPatientId]);
    if (circleCheck.rows.length === 0) {
        throw new AppError_1.AppError('TARGET_PATIENT_UNAUTHORIZED', 'Patient is not linked to an active Care Circle', 403);
    }
    let authorizedCircleId = null;
    let isMemberWithoutPermission = false;
    for (const row of circleCheck.rows) {
        if (row.owner_id === user.id) {
            authorizedCircleId = row.circle_id;
            break;
        }
        const memberRes = await config_1.default.query(`SELECT m.id,
              EXISTS (
                SELECT 1 FROM circle_permissions p
                WHERE p.member_id = m.id AND p.permission_name = 'Search/Request Caregivers'
              ) AS has_perm
       FROM care_circle_members m
       WHERE m.circle_id = $1 AND m.user_id = $2`, [row.circle_id, user.id]);
        if (memberRes.rows[0]) {
            if (memberRes.rows[0].has_perm) {
                authorizedCircleId = row.circle_id;
                break;
            }
            isMemberWithoutPermission = true;
        }
    }
    if (!authorizedCircleId) {
        if (isMemberWithoutPermission) {
            throw new AppError_1.AppError('SEARCH_REQUEST_CAREGIVERS_PERMISSION_REQUIRED', 'You require the "Search/Request Caregivers" permission in the patient\'s Care Circle to manage care requirements', 403);
        }
        throw new AppError_1.AppError('TARGET_PATIENT_UNAUTHORIZED', 'You are not authorized for this patient', 403);
    }
    return {
        patientId: targetPatientId,
        circleId: authorizedCircleId,
        canManage: true,
        isAssistedReadOnly: false,
    };
}
function validatePublishReadyAndContent(merged) {
    if (merged.title)
        (0, publicationSafety_1.scanPublicTextForViolations)(merged.title, 'title', 'REQUIREMENT');
    if (merged.care_summary)
        (0, publicationSafety_1.scanPublicTextForViolations)(merged.care_summary, 'careSummary', 'REQUIREMENT');
    if (merged.general_area)
        (0, publicationSafety_1.scanPublicTextForViolations)(merged.general_area, 'generalArea', 'REQUIREMENT');
    if (merged.city)
        (0, publicationSafety_1.scanPublicTextForViolations)(merged.city, 'city', 'REQUIREMENT');
    if (merged.publication_review_status && ['UNDER_REVIEW', 'REMOVED'].includes(merged.publication_review_status)) {
        throw new AppError_1.AppError('REQUIREMENT_UNDER_REVIEW', 'This care requirement is under moderation review', 403);
    }
    if (!merged.public_visibility_consent) {
        throw new AppError_1.AppError('CONSENT_REQUIRED', 'Explicit publicVisibilityConsent = true is required before publishing a care requirement', 409);
    }
    const missing = getRequirementMissingPublishFields(merged);
    if (missing.length > 0) {
        throw new AppError_1.AppError('INCOMPLETE_REQUIREMENT', `Care requirement cannot be published until required fields are complete: ${missing.join(', ')}`, 422);
    }
}
// ─── Care Requirements CRUD / Publish / Pause / Close ────────────────────────
async function createCareRequirement(user, rawBody) {
    const parsed = marketplace_types_1.CareRequirementBaseSchema.parse(rawBody ?? {});
    const ctx = await resolveRequirementActorContext(user, parsed.patientId);
    const preferredRole = (0, marketplace_types_1.validateRoleStrict)(parsed.preferredRole);
    const { requiredCapabilities, requestedShifts, supportNeeds, preferredLanguages } = (0, marketplace_types_1.validateRequirementArrays)(parsed);
    if (parsed.title)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.title, 'title', 'REQUIREMENT');
    if (parsed.careSummary)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.careSummary, 'careSummary', 'REQUIREMENT');
    if (parsed.generalArea)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.generalArea, 'generalArea', 'REQUIREMENT');
    if (parsed.city)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.city, 'city', 'REQUIREMENT');
    const scheduleTimezone = (0, publicationSafety_1.assertValidTimezone)(parsed.scheduleTimezone || 'Asia/Kolkata');
    if ((parsed.budgetMinInr != null || parsed.budgetMaxInr != null) && !parsed.budgetType) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'budgetType (HOURLY or DAILY) is required when specifying budget amounts', 422);
    }
    const requestedStatus = parsed.status || 'DRAFT';
    const publicConsent = parsed.publicVisibilityConsent === true;
    if (requestedStatus !== 'DRAFT' && !publicConsent) {
        throw new AppError_1.AppError('CONSENT_REQUIRED', 'Explicit publicVisibilityConsent = true is required to create an OPEN or PAUSED requirement', 409);
    }
    const candidateRow = {
        title: parsed.title ?? null,
        care_summary: parsed.careSummary ?? null,
        city: parsed.city ?? null,
        general_area: parsed.generalArea ?? null,
        preferred_role: preferredRole,
        dementia_experience_required: parsed.dementiaExperienceRequired === true,
        support_needs: supportNeeds ?? [],
        schedule_type: parsed.scheduleType ?? null,
        requested_shifts: requestedShifts ?? null,
        days_of_week: parsed.daysOfWeek ?? null,
        start_date: parsed.startDate ?? null,
        end_date: parsed.endDate ?? null,
        schedule_timezone: scheduleTimezone,
        required_capabilities: requiredCapabilities ?? [],
        preferred_languages: preferredLanguages ?? [],
        budget_type: parsed.budgetType ?? null,
        budget_min_inr: parsed.budgetMinInr ?? null,
        budget_max_inr: parsed.budgetMaxInr ?? null,
        status: requestedStatus,
        public_visibility_consent: publicConsent,
        publication_review_status: 'PENDING_AUTO_CHECK',
    };
    if (requestedStatus !== 'DRAFT') {
        validatePublishReadyAndContent(candidateRow);
    }
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        // Lock target patient row to prevent concurrent creation beyond quota
        const patRes = await client.query(`SELECT id, role, is_active, deleted_at FROM users WHERE id = $1 FOR UPDATE`, [ctx.patientId]);
        const pat = patRes.rows[0];
        if (!pat || pat.role !== 'PATIENT' || !pat.is_active || pat.deleted_at) {
            throw new AppError_1.AppError('NOT_FOUND', 'Target patient not found or inactive', 404);
        }
        const activeCountRes = await client.query(`SELECT COUNT(*)::int AS cnt FROM care_requirements
       WHERE patient_id = $1 AND status IN ('DRAFT', 'OPEN', 'PAUSED')`, [ctx.patientId]);
        if ((activeCountRes.rows[0]?.cnt ?? 0) >= MAX_ACTIVE_REQUIREMENTS_PER_PATIENT) {
            throw new AppError_1.AppError('MAX_ACTIVE_REQUIREMENTS_EXCEEDED', `A patient can have at most ${MAX_ACTIVE_REQUIREMENTS_PER_PATIENT} active or draft care requirements at a time`, 422);
        }
        const insertRes = await client.query(`INSERT INTO care_requirements (
         patient_id, circle_id, posted_by,
         title, care_summary, city, general_area, preferred_role,
         dementia_experience_required, support_needs, schedule_type,
         requested_shifts, days_of_week, start_date, end_date, schedule_timezone,
         required_capabilities, preferred_languages,
         budget_type, budget_min_inr, budget_max_inr,
         status, public_visibility_consent, consent_granted_at, publication_review_status
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25
       )
       RETURNING *`, [
            ctx.patientId,
            ctx.circleId,
            user.id,
            candidateRow.title,
            candidateRow.care_summary,
            candidateRow.city,
            candidateRow.general_area,
            candidateRow.preferred_role,
            candidateRow.dementia_experience_required,
            candidateRow.support_needs,
            candidateRow.schedule_type,
            candidateRow.requested_shifts,
            candidateRow.days_of_week,
            candidateRow.start_date,
            candidateRow.end_date,
            candidateRow.schedule_timezone,
            candidateRow.required_capabilities,
            candidateRow.preferred_languages,
            candidateRow.budget_type,
            candidateRow.budget_min_inr,
            candidateRow.budget_max_inr,
            requestedStatus,
            publicConsent,
            publicConsent ? new Date() : null,
            requestedStatus === 'OPEN' ? 'APPROVED' : 'PENDING_AUTO_CHECK',
        ]);
        await client.query('COMMIT');
        return mapCareRequirementOwnerDTO(insertRes.rows[0]);
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}
async function listMyCareRequirements(user, rawQuery) {
    const query = marketplace_types_1.MyRequirementsQuerySchema.parse(rawQuery ?? {});
    const ctx = await resolveRequirementActorContext(user, query.patientId, {
        allowAssistedReadOnly: true,
    });
    if (ctx.isAssistedReadOnly) {
        const countsRes = await config_1.default.query(`SELECT
         COUNT(*) FILTER (WHERE status = 'OPEN' AND public_visibility_consent = TRUE)::int AS open_cnt,
         COUNT(*) FILTER (WHERE status = 'PAUSED')::int AS paused_cnt
       FROM care_requirements
       WHERE patient_id = $1`, [ctx.patientId]);
        const openCnt = countsRes.rows[0]?.open_cnt ?? 0;
        const pausedCnt = countsRes.rows[0]?.paused_cnt ?? 0;
        const hasActiveSearch = openCnt > 0 || pausedCnt > 0;
        const statusLabel = openCnt > 0
            ? 'Your family care circle is currently looking for a caregiver.'
            : pausedCnt > 0
                ? 'Your family care circle has paused its caregiver search.'
                : 'No active caregiver search at the moment.';
        return {
            mode: 'ASSISTED_READ_ONLY',
            recruitmentStatus: {
                hasActiveSearch,
                openRequirementsCount: openCnt,
                pausedRequirementsCount: pausedCnt,
                statusLabel,
            },
            requirements: [],
        };
    }
    const params = [ctx.patientId];
    let statusSql = '';
    if (query.status && query.status !== 'ALL') {
        params.push(query.status);
        statusSql = `AND status = $2`;
    }
    const res = await config_1.default.query(`SELECT * FROM care_requirements
     WHERE patient_id = $1 ${statusSql}
     ORDER BY (status = 'OPEN') DESC, updated_at DESC, created_at DESC`, params);
    return {
        mode: 'MANAGED',
        requirements: res.rows.map(mapCareRequirementOwnerDTO),
    };
}
async function getMyCareRequirementById(user, requirementId) {
    const res = await config_1.default.query(`SELECT * FROM care_requirements WHERE id = $1`, [requirementId]);
    const row = res.rows[0];
    if (!row) {
        throw new AppError_1.AppError('NOT_FOUND', 'Care requirement not found', 404);
    }
    await resolveRequirementActorContext(user, row.patient_id);
    return mapCareRequirementOwnerDTO(row);
}
async function updateCareRequirement(user, requirementId, rawBody) {
    const parsed = marketplace_types_1.CareRequirementBaseSchema.parse(rawBody ?? {});
    const { requiredCapabilities, requestedShifts, supportNeeds, preferredLanguages } = (0, marketplace_types_1.validateRequirementArrays)(parsed);
    if (parsed.title)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.title, 'title', 'REQUIREMENT');
    if (parsed.careSummary)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.careSummary, 'careSummary', 'REQUIREMENT');
    if (parsed.generalArea)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.generalArea, 'generalArea', 'REQUIREMENT');
    if (parsed.city)
        (0, publicationSafety_1.scanPublicTextForViolations)(parsed.city, 'city', 'REQUIREMENT');
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        const existingRes = await client.query(`SELECT * FROM care_requirements WHERE id = $1 FOR UPDATE`, [requirementId]);
        const existing = existingRes.rows[0];
        if (!existing) {
            throw new AppError_1.AppError('NOT_FOUND', 'Care requirement not found', 404);
        }
        // Revalidate current authorization for requirement's patient & circle
        const ctx = await resolveRequirementActorContext(user, existing.patient_id);
        if (['CLOSED', 'FILLED'].includes(existing.status)) {
            throw new AppError_1.AppError('INVALID_STATE', `Cannot modify a ${existing.status.toLowerCase()} care requirement`, 409);
        }
        const nextStartDate = parsed.startDate !== undefined ? parsed.startDate : formatDateOnly(existing.start_date);
        const nextEndDate = parsed.endDate !== undefined ? parsed.endDate : formatDateOnly(existing.end_date);
        if (nextEndDate != null && !nextStartDate) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'startDate is required when endDate is set', 422);
        }
        if (nextEndDate != null && nextStartDate && nextEndDate < nextStartDate) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'endDate cannot be earlier than startDate', 422);
        }
        const nextBudgetType = parsed.budgetType !== undefined ? parsed.budgetType : existing.budget_type;
        const nextBudgetMin = parsed.budgetMinInr !== undefined
            ? parsed.budgetMinInr
            : existing.budget_min_inr != null
                ? Number(existing.budget_min_inr)
                : null;
        const nextBudgetMax = parsed.budgetMaxInr !== undefined
            ? parsed.budgetMaxInr
            : existing.budget_max_inr != null
                ? Number(existing.budget_max_inr)
                : null;
        if ((nextBudgetMin != null || nextBudgetMax != null) && !nextBudgetType) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'budgetType is required when setting budget amounts', 422);
        }
        if (nextBudgetMin != null && nextBudgetMax != null && nextBudgetMax < nextBudgetMin) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'budgetMaxInr must be greater than or equal to budgetMinInr', 422);
        }
        const nextRole = parsed.preferredRole !== undefined
            ? (0, marketplace_types_1.validateRoleStrict)(parsed.preferredRole)
            : existing.preferred_role;
        const nextTimezone = parsed.scheduleTimezone
            ? (0, publicationSafety_1.assertValidTimezone)(parsed.scheduleTimezone)
            : existing.schedule_timezone || 'Asia/Kolkata';
        const nextConsent = parsed.publicVisibilityConsent !== undefined
            ? parsed.publicVisibilityConsent
            : Boolean(existing.public_visibility_consent);
        const nextStatus = parsed.status !== undefined ? parsed.status : existing.status;
        const merged = {
            ...existing,
            circle_id: existing.circle_id ?? ctx.circleId,
            title: parsed.title !== undefined ? parsed.title : existing.title,
            care_summary: parsed.careSummary !== undefined ? parsed.careSummary : existing.care_summary,
            city: parsed.city !== undefined ? parsed.city : existing.city,
            general_area: parsed.generalArea !== undefined ? parsed.generalArea : existing.general_area,
            preferred_role: nextRole,
            dementia_experience_required: parsed.dementiaExperienceRequired !== undefined
                ? parsed.dementiaExperienceRequired
                : Boolean(existing.dementia_experience_required),
            support_needs: supportNeeds !== undefined ? supportNeeds : existing.support_needs,
            schedule_type: parsed.scheduleType !== undefined ? parsed.scheduleType : existing.schedule_type,
            requested_shifts: requestedShifts !== undefined ? requestedShifts : existing.requested_shifts,
            days_of_week: parsed.daysOfWeek !== undefined ? parsed.daysOfWeek : existing.days_of_week,
            start_date: nextStartDate,
            end_date: nextEndDate,
            schedule_timezone: nextTimezone,
            required_capabilities: requiredCapabilities !== undefined ? requiredCapabilities : existing.required_capabilities,
            preferred_languages: preferredLanguages !== undefined ? preferredLanguages : existing.preferred_languages,
            budget_type: nextBudgetType,
            budget_min_inr: nextBudgetMin,
            budget_max_inr: nextBudgetMax,
            status: nextStatus,
            public_visibility_consent: nextConsent,
        };
        if (nextStatus !== 'DRAFT') {
            validatePublishReadyAndContent(merged);
        }
        const updateRes = await client.query(`UPDATE care_requirements
       SET circle_id = $1,
           title = $2,
           care_summary = $3,
           city = $4,
           general_area = $5,
           preferred_role = $6,
           dementia_experience_required = $7,
           support_needs = $8,
           schedule_type = $9,
           requested_shifts = $10,
           days_of_week = $11,
           start_date = $12,
           end_date = $13,
           schedule_timezone = $14,
           required_capabilities = $15,
           preferred_languages = $16,
           budget_type = $17,
           budget_min_inr = $18,
           budget_max_inr = $19,
           status = $20::varchar,
           public_visibility_consent = $21::boolean,
           consent_granted_at = CASE WHEN $21::boolean = TRUE THEN COALESCE(consent_granted_at, NOW()) ELSE consent_granted_at END,
           publication_review_status = CASE
             WHEN publication_review_status IN ('UNDER_REVIEW', 'REMOVED') THEN publication_review_status
             WHEN $20::varchar = 'OPEN' THEN 'APPROVED'
             ELSE publication_review_status
           END,
           updated_at = NOW()
       WHERE id = $22
       RETURNING *`, [
            merged.circle_id,
            merged.title,
            merged.care_summary,
            merged.city,
            merged.general_area,
            merged.preferred_role,
            merged.dementia_experience_required,
            merged.support_needs,
            merged.schedule_type,
            merged.requested_shifts,
            merged.days_of_week,
            merged.start_date,
            merged.end_date,
            merged.schedule_timezone,
            merged.required_capabilities,
            merged.preferred_languages,
            merged.budget_type,
            merged.budget_min_inr,
            merged.budget_max_inr,
            merged.status,
            merged.public_visibility_consent,
            requirementId,
        ]);
        await client.query('COMMIT');
        return mapCareRequirementOwnerDTO(updateRes.rows[0]);
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}
async function publishCareRequirement(user, requirementId, rawBody) {
    marketplace_types_1.CareRequirementPublishSchema.parse(rawBody ?? {});
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        const res = await client.query(`SELECT * FROM care_requirements WHERE id = $1 FOR UPDATE`, [requirementId]);
        const existing = res.rows[0];
        if (!existing) {
            throw new AppError_1.AppError('NOT_FOUND', 'Care requirement not found', 404);
        }
        await resolveRequirementActorContext(user, existing.patient_id);
        if (['CLOSED', 'FILLED'].includes(existing.status)) {
            throw new AppError_1.AppError('INVALID_STATE', `Cannot publish a ${existing.status.toLowerCase()} care requirement`, 409);
        }
        const candidate = { ...existing, status: 'OPEN', public_visibility_consent: true };
        validatePublishReadyAndContent(candidate);
        const updated = await client.query(`UPDATE care_requirements
       SET status = 'OPEN',
           public_visibility_consent = TRUE,
           consent_granted_at = COALESCE(consent_granted_at, NOW()),
           publication_review_status = CASE
             WHEN publication_review_status IN ('UNDER_REVIEW', 'REMOVED') THEN publication_review_status
             ELSE 'APPROVED'
           END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`, [requirementId]);
        await client.query('COMMIT');
        return mapCareRequirementOwnerDTO(updated.rows[0]);
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}
async function pauseCareRequirement(user, requirementId) {
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        const res = await client.query(`SELECT * FROM care_requirements WHERE id = $1 FOR UPDATE`, [requirementId]);
        const existing = res.rows[0];
        if (!existing) {
            throw new AppError_1.AppError('NOT_FOUND', 'Care requirement not found', 404);
        }
        await resolveRequirementActorContext(user, existing.patient_id);
        if (existing.status !== 'OPEN') {
            throw new AppError_1.AppError('INVALID_STATE', 'Only OPEN care requirements can be paused', 409);
        }
        const updated = await client.query(`UPDATE care_requirements
       SET status = 'PAUSED', updated_at = NOW()
       WHERE id = $1
       RETURNING *`, [requirementId]);
        await client.query('COMMIT');
        return mapCareRequirementOwnerDTO(updated.rows[0]);
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}
async function closeCareRequirement(user, requirementId, rawBody) {
    const input = marketplace_types_1.CareRequirementCloseSchema.parse(rawBody ?? {});
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        const res = await client.query(`SELECT * FROM care_requirements WHERE id = $1 FOR UPDATE`, [requirementId]);
        const existing = res.rows[0];
        if (!existing) {
            throw new AppError_1.AppError('NOT_FOUND', 'Care requirement not found', 404);
        }
        await resolveRequirementActorContext(user, existing.patient_id);
        if (['CLOSED', 'FILLED'].includes(existing.status)) {
            throw new AppError_1.AppError('INVALID_STATE', `Care requirement is already ${existing.status.toLowerCase()}`, 409);
        }
        const updated = await client.query(`UPDATE care_requirements
       SET status = $2,
           closed_reason = $3,
           closed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`, [
            requirementId,
            input.status,
            input.closedReason || (input.status === 'FILLED' ? 'HIRED_MATCH' : 'NO_LONGER_NEEDED'),
        ]);
        await client.query('COMMIT');
        return mapCareRequirementOwnerDTO(updated.rows[0]);
    }
    catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
    finally {
        client.release();
    }
}
// ─── Caregiver Opportunity Search & Saved Bookmarks ──────────────────────────
async function searchOpportunities(user, rawQuery) {
    if (user.role !== 'CAREGIVER') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only caregivers can browse care opportunities', 403);
    }
    const params = marketplace_types_1.OpportunitySearchQuerySchema.parse(rawQuery ?? {});
    const values = [user.id]; // $1 = caregiver_id for saved check
    const whereClauses = [exports.ACTIVE_PUBLIC_REQUIREMENT_SQL];
    let idx = 2;
    const qText = params.query || params.search;
    if (qText && qText.trim().length > 0) {
        values.push(`%${qText.trim()}%`);
        whereClauses.push(`(
      req.title ILIKE $${idx} OR
      req.care_summary ILIKE $${idx} OR
      req.city ILIKE $${idx} OR
      COALESCE(req.general_area, '') ILIKE $${idx}
    )`);
        idx++;
    }
    if (params.city && params.city.trim().length > 0) {
        const aliases = (0, cityNormalizer_1.getCityAliases)(params.city);
        if (aliases.length > 0) {
            values.push((0, cityNormalizer_1.buildCityRegexPattern)(aliases));
            whereClauses.push(`req.city ~* $${idx}`);
            idx++;
        }
    }
    if (params.scheduleType) {
        values.push(params.scheduleType);
        whereClauses.push(`req.schedule_type = $${idx}`);
        idx++;
    }
    if (params.preferredRole && params.preferredRole.trim().length > 0) {
        const role = (0, marketplace_types_1.validateRoleStrict)(params.preferredRole);
        values.push(role);
        whereClauses.push(`req.preferred_role = $${idx}`);
        idx++;
    }
    const validatedArrays = (0, marketplace_types_1.validateRequirementArrays)({
        requiredCapabilities: params.capabilities,
        requestedShifts: params.shifts,
        supportNeeds: params.supportNeeds,
        preferredLanguages: params.languages,
    });
    if (validatedArrays.requiredCapabilities && validatedArrays.requiredCapabilities.length > 0) {
        values.push(validatedArrays.requiredCapabilities);
        whereClauses.push(`req.required_capabilities && $${idx}::text[]`);
        idx++;
    }
    if (validatedArrays.supportNeeds && validatedArrays.supportNeeds.length > 0) {
        values.push(validatedArrays.supportNeeds);
        whereClauses.push(`req.support_needs && $${idx}::text[]`);
        idx++;
    }
    if (validatedArrays.requestedShifts && validatedArrays.requestedShifts.length > 0) {
        values.push(validatedArrays.requestedShifts);
        whereClauses.push(`req.requested_shifts && $${idx}::text[]`);
        idx++;
    }
    if (validatedArrays.preferredLanguages && validatedArrays.preferredLanguages.length > 0) {
        values.push(validatedArrays.preferredLanguages);
        whereClauses.push(`(cardinality(req.preferred_languages) = 0 OR req.preferred_languages && $${idx}::text[])`);
        idx++;
    }
    if (params.daysOfWeek && params.daysOfWeek.length > 0) {
        values.push(params.daysOfWeek);
        whereClauses.push(`req.days_of_week && $${idx}::int[]`);
        idx++;
    }
    if (params.budgetType) {
        values.push(params.budgetType);
        whereClauses.push(`req.budget_type = $${idx}`);
        idx++;
    }
    if (params.minRateInr !== undefined) {
        values.push(params.minRateInr);
        whereClauses.push(`req.budget_max_inr >= $${idx}`);
        idx++;
    }
    if (params.maxRateInr !== undefined) {
        values.push(params.maxRateInr);
        whereClauses.push(`COALESCE(req.budget_min_inr, req.budget_max_inr) <= $${idx}`);
        idx++;
    }
    if (params.dementiaExperienceRequired === true) {
        whereClauses.push(`req.dementia_experience_required = TRUE`);
    }
    // Prevent comparing HOURLY and DAILY amounts blindly
    if ((params.sortBy === 'rate_desc' || params.sortBy === 'rate_asc') && !params.budgetType) {
        throw new AppError_1.AppError('BUDGET_TYPE_REQUIRED_FOR_RATE_SORT', 'budgetType (HOURLY or DAILY) is required when sorting opportunities by rate', 422);
    }
    let orderClause;
    switch (params.sortBy) {
        case 'rate_desc':
            orderClause = `ORDER BY req.budget_max_inr DESC, req.created_at DESC, req.id ASC`;
            break;
        case 'rate_asc':
            orderClause = `ORDER BY COALESCE(req.budget_min_inr, req.budget_max_inr) ASC, req.created_at DESC, req.id ASC`;
            break;
        case 'newest':
        default:
            orderClause = `ORDER BY req.created_at DESC, req.id ASC`;
            break;
    }
    const page = Math.max(1, params.page);
    const limit = Math.min(50, Math.max(1, params.limit));
    const offset = (page - 1) * limit;
    const fromJoinSql = `
    FROM care_requirements req
    JOIN users pat ON pat.id = req.patient_id
    JOIN users poster ON poster.id = req.posted_by
    LEFT JOIN patient_profiles pp ON pp.user_id = req.patient_id
    LEFT JOIN saved_opportunities so ON so.requirement_id = req.id AND so.caregiver_id = $1
    WHERE ${whereClauses.join(' AND ')}
  `;
    // Separate accurate total count even when page > totalPages
    const countRes = await config_1.default.query(`SELECT COUNT(*)::int AS total ${fromJoinSql}`, values);
    const total = countRes.rows[0]?.total ?? 0;
    const totalPages = total === 0 ? 1 : Math.ceil(total / limit);
    const hasMore = page < totalPages;
    const dataValues = [...values, limit, offset];
    const rowsRes = await config_1.default.query(`SELECT
       req.id, req.title, req.care_summary, req.city, req.general_area,
       req.preferred_role, req.dementia_experience_required, req.support_needs,
       req.schedule_type, req.requested_shifts, req.days_of_week,
       req.start_date, req.end_date, req.schedule_timezone,
       req.required_capabilities, req.preferred_languages,
       req.budget_type, req.budget_min_inr, req.budget_max_inr,
       req.status, req.posted_by, req.patient_id, req.created_at, req.updated_at,
       (so.requirement_id IS NOT NULL) AS is_saved
     ${fromJoinSql}
     ${orderClause}
     LIMIT $${idx} OFFSET $${idx + 1}`, dataValues);
    return {
        opportunities: rowsRes.rows.map(mapOpportunityPublicDTO),
        pagination: {
            total,
            page,
            limit,
            totalPages,
            hasMore,
        },
    };
}
async function getOpportunityById(user, requirementId) {
    if (user.role !== 'CAREGIVER') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only caregivers can view care opportunities', 403);
    }
    const res = await config_1.default.query(`SELECT
       req.id, req.title, req.care_summary, req.city, req.general_area,
       req.preferred_role, req.dementia_experience_required, req.support_needs,
       req.schedule_type, req.requested_shifts, req.days_of_week,
       req.start_date, req.end_date, req.schedule_timezone,
       req.required_capabilities, req.preferred_languages,
       req.budget_type, req.budget_min_inr, req.budget_max_inr,
       req.status, req.posted_by, req.patient_id, req.created_at, req.updated_at,
       (so.requirement_id IS NOT NULL) AS is_saved
     FROM care_requirements req
     JOIN users pat ON pat.id = req.patient_id
     JOIN users poster ON poster.id = req.posted_by
     LEFT JOIN patient_profiles pp ON pp.user_id = req.patient_id
     LEFT JOIN saved_opportunities so ON so.requirement_id = req.id AND so.caregiver_id = $2
     WHERE req.id = $1
       AND ${exports.ACTIVE_PUBLIC_REQUIREMENT_SQL}`, [requirementId, user.id]);
    if (!res.rows[0]) {
        throw new AppError_1.AppError('NOT_FOUND', 'Care opportunity not found or no longer available', 404);
    }
    return mapOpportunityPublicDTO(res.rows[0]);
}
async function listSavedOpportunities(user, rawQuery = {}) {
    if (user.role !== 'CAREGIVER') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only caregivers can view saved opportunities', 403);
    }
    const params = marketplace_types_1.SavedOpportunitiesQuerySchema.parse(rawQuery ?? {});
    const page = Math.max(1, params.page);
    const limit = Math.min(50, Math.max(1, params.limit));
    const offset = (page - 1) * limit;
    const fromJoinSql = `
    FROM saved_opportunities so
    JOIN care_requirements req ON req.id = so.requirement_id
    JOIN users pat ON pat.id = req.patient_id
    JOIN users poster ON poster.id = req.posted_by
    LEFT JOIN patient_profiles pp ON pp.user_id = req.patient_id
    WHERE so.caregiver_id = $1
      AND ${exports.ACTIVE_PUBLIC_REQUIREMENT_SQL}
  `;
    const countRes = await config_1.default.query(`SELECT COUNT(*)::int AS total ${fromJoinSql}`, [user.id]);
    const total = countRes.rows[0]?.total ?? 0;
    const totalPages = total === 0 ? 1 : Math.ceil(total / limit);
    const hasMore = page < totalPages;
    // Strictly hides withdrawn/closed/paused/unauthorized requirements from bookmarks
    const res = await config_1.default.query(`SELECT
       req.id, req.title, req.care_summary, req.city, req.general_area,
       req.preferred_role, req.dementia_experience_required, req.support_needs,
       req.schedule_type, req.requested_shifts, req.days_of_week,
       req.start_date, req.end_date, req.schedule_timezone,
       req.required_capabilities, req.preferred_languages,
       req.budget_type, req.budget_min_inr, req.budget_max_inr,
       req.status, req.posted_by, req.patient_id, req.created_at, req.updated_at,
       TRUE AS is_saved
     ${fromJoinSql}
     ORDER BY so.created_at DESC, req.id ASC
     LIMIT $2 OFFSET $3`, [user.id, limit, offset]);
    return {
        opportunities: res.rows.map(mapOpportunityPublicDTO),
        pagination: {
            total,
            page,
            limit,
            totalPages,
            hasMore,
        },
    };
}
async function saveOpportunity(user, requirementId) {
    if (user.role !== 'CAREGIVER') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only caregivers can save opportunities', 403);
    }
    const eligibleRes = await config_1.default.query(`SELECT req.id
     FROM care_requirements req
     JOIN users pat ON pat.id = req.patient_id
     JOIN users poster ON poster.id = req.posted_by
     LEFT JOIN patient_profiles pp ON pp.user_id = req.patient_id
     WHERE req.id = $1
       AND ${exports.ACTIVE_PUBLIC_REQUIREMENT_SQL}`, [requirementId]);
    if (!eligibleRes.rows[0]) {
        throw new AppError_1.AppError('NOT_FOUND', 'Care opportunity not found or not open for saving', 404);
    }
    await config_1.default.query(`INSERT INTO saved_opportunities (caregiver_id, requirement_id)
     VALUES ($1, $2)
     ON CONFLICT (caregiver_id, requirement_id) DO NOTHING`, [user.id, requirementId]);
    return { saved: true, requirementId };
}
async function removeSavedOpportunity(user, requirementId) {
    if (user.role !== 'CAREGIVER') {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Only caregivers can manage saved opportunities', 403);
    }
    await config_1.default.query(`DELETE FROM saved_opportunities WHERE caregiver_id = $1 AND requirement_id = $2`, [user.id, requirementId]);
    return { saved: false, requirementId };
}
// ─── Marketplace Reporting & Abuse Prevention ────────────────────────────────
async function createMarketplaceReport(user, rawBody) {
    const input = marketplace_types_1.MarketplaceReportCreateSchema.parse(rawBody ?? {});
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        // Verify target exists and reporter is not reporting themselves
        if (input.targetType === 'CAREGIVER_PROFILE') {
            if (input.targetId === user.id) {
                throw new AppError_1.AppError('VALIDATION_ERROR', 'You cannot report your own profile', 422);
            }
            const r = await client.query(`SELECT user_id FROM caregiver_profiles WHERE user_id = $1 FOR UPDATE`, [input.targetId]);
            if (!r.rows[0])
                throw new AppError_1.AppError('NOT_FOUND', 'Target caregiver profile not found', 404);
        }
        else if (input.targetType === 'CAREGIVER_SERVICE') {
            const r = await client.query(`SELECT id, caregiver_id FROM caregiver_services WHERE id = $1 FOR UPDATE`, [input.targetId]);
            if (!r.rows[0])
                throw new AppError_1.AppError('NOT_FOUND', 'Target service listing not found', 404);
            if (r.rows[0].caregiver_id === user.id) {
                throw new AppError_1.AppError('VALIDATION_ERROR', 'You cannot report your own service listing', 422);
            }
        }
        else {
            const r = await client.query(`SELECT id, posted_by, patient_id FROM care_requirements WHERE id = $1 FOR UPDATE`, [input.targetId]);
            if (!r.rows[0])
                throw new AppError_1.AppError('NOT_FOUND', 'Target care requirement not found', 404);
            if (r.rows[0].posted_by === user.id || r.rows[0].patient_id === user.id) {
                throw new AppError_1.AppError('VALIDATION_ERROR', 'You cannot report your own care requirement', 422);
            }
        }
        const dupCheck = await client.query(`SELECT id FROM marketplace_reports WHERE reporter_id = $1 AND target_type = $2 AND target_id = $3`, [user.id, input.targetType, input.targetId]);
        if (dupCheck.rows[0]) {
            throw new AppError_1.AppError('ALREADY_REPORTED', 'You have already submitted a report for this listing', 409);
        }
        const ins = await client.query(`INSERT INTO marketplace_reports (reporter_id, target_type, target_id, reason_code, details)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, target_type, target_id, reason_code, status, created_at`, [user.id, input.targetType, input.targetId, input.reasonCode, input.details || null]);
        const cntRes = await client.query(`SELECT COUNT(*)::int AS cnt FROM marketplace_reports
       WHERE target_type = $1 AND target_id = $2 AND status = 'OPEN'`, [input.targetType, input.targetId]);
        const openReports = cntRes.rows[0]?.cnt ?? 0;
        let escalatedToReview = false;
        if (openReports >= AUTO_REVIEW_REPORT_THRESHOLD) {
            escalatedToReview = true;
            if (input.targetType === 'CAREGIVER_PROFILE') {
                await client.query(`UPDATE caregiver_profiles SET publication_review_status = 'UNDER_REVIEW', updated_at = NOW() WHERE user_id = $1`, [input.targetId]);
            }
            else if (input.targetType === 'CAREGIVER_SERVICE') {
                await client.query(`UPDATE caregiver_services SET publication_review_status = 'UNDER_REVIEW', updated_at = NOW() WHERE id = $1`, [input.targetId]);
            }
            else {
                await client.query(`UPDATE care_requirements SET publication_review_status = 'UNDER_REVIEW', updated_at = NOW() WHERE id = $1`, [input.targetId]);
            }
        }
        await client.query('COMMIT');
        return {
            report: {
                id: ins.rows[0].id,
                targetType: ins.rows[0].target_type,
                targetId: ins.rows[0].target_id,
                reasonCode: ins.rows[0].reason_code,
                status: ins.rows[0].status,
                createdAt: new Date(ins.rows[0].created_at).toISOString(),
            },
            escalatedToReview,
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
//# sourceMappingURL=requirementsAndOpportunities.service.js.map