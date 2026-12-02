"use strict";
/**
 * SureStep — modules/family/family.router.ts
 *
 * Family profile and notification-preference APIs.
 * All routes require authentication and the FAMILY role.
 *
 * GET  /api/v1/family/profile             — get family profile / notification prefs
 * PATCH /api/v1/family/profile            — update notification prefs
 *
 * Patient summaries and Care Circle membership are canonical Care Circle
 * read surfaces (GET /care-circles/my, GET /care-circles/:circleId).
 */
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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const languages_1 = require("../../shared/constants/languages");
const config_1 = __importDefault(require("../../db/config"));
const zod_1 = require("zod");
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
// ─── Retired Family Link/Read Aliases (410 GONE) ─────────────────────────────
const deprecatedFamilyReadHandler = (_req, _res, next) => {
    next(new AppError_1.AppError('ENDPOINT_DEPRECATED', 'This Family read endpoint is retired. Use GET /api/v1/care-circles/my and GET /api/v1/care-circles/:circleId for Patient summaries and Care Circle membership.', 410));
};
router.all('/my-patient', deprecatedFamilyReadHandler);
router.all('/care-circle', deprecatedFamilyReadHandler);
// ─── Care Notes (Decommissioned Legacy Functionality) ─────────────────────────
const deprecatedCareNotesHandler = (_req, _res, next) => {
    next(new AppError_1.AppError('DEPRECATED_ENDPOINT', 'Legacy care notes endpoints are deprecated. Care Notes is not an active entity in the authoritative V1 domain architecture.', 410));
};
router.all('/care-notes', deprecatedCareNotesHandler);
router.all('/care-notes/*', deprecatedCareNotesHandler);
// ─── Invite Code Validation & Redemption (Decommissioned) ─────────────────────
const deprecatedFamilyInviteHandler = (_req, _res, next) => {
    next(new AppError_1.AppError('DEPRECATED_ENDPOINT', 'Legacy alphanumeric invite code endpoints are deprecated. Use canonical 6-digit Care Circle invitations at /api/v1/care-circles/invitations/:code/join', 410));
};
router.post('/invite-code/validate', deprecatedFamilyInviteHandler);
router.post('/invite-code/redeem', deprecatedFamilyInviteHandler);
// ─── Request Access by Phone (Decommissioned) ─────────────────────────────────
router.post('/request-access', deprecatedFamilyInviteHandler);
// ─── My Access Status ─────────────────────────────────────────────────────────
// Check if the family member has a pending request (for polling on LinkPatient screen)
router.get('/access-status', (0, authenticate_1.requireRoles)('FAMILY'), (0, response_1.asyncHandler)(async (req, res) => {
    const result = await config_1.default.query(`SELECT cjr.id, cjr.status, cjr.created_at, c.id as circle_id, c.name as circle_name
       FROM circle_join_requests cjr
       JOIN care_circles c ON cjr.circle_id = c.id
       WHERE cjr.user_id = $1 AND c.terminated_at IS NULL
       ORDER BY cjr.created_at DESC LIMIT 1`, [req.user.id]);
    (0, response_1.ok)(res, { status: result.rows[0] ?? null });
}));
// ─── Family Profile / Notification Preferences ───────────────────────────────
router.get('/profile', (0, authenticate_1.requireRoles)('FAMILY'), (0, response_1.asyncHandler)(async (req, res) => {
    const result = await config_1.default.query(`SELECT fp.*, u.name, u.photo_url, u.phone, u.city, u.date_of_birth, u.gender, u.preferred_language
       FROM family_profiles fp JOIN users u ON u.id = fp.user_id
       WHERE fp.user_id = $1`, [req.user.id]);
    // Auto-create profile row if it doesn't exist yet
    if (!result.rows[0]) {
        await config_1.default.query(`INSERT INTO family_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [req.user.id]);
        const fresh = await config_1.default.query(`SELECT fp.*, u.name, u.photo_url, u.phone, u.city, u.date_of_birth, u.gender, u.preferred_language FROM family_profiles fp JOIN users u ON u.id = fp.user_id WHERE fp.user_id = $1`, [req.user.id]);
        const freshRow = fresh.rows[0];
        return (0, response_1.ok)(res, {
            profile: freshRow
                ? { ...freshRow, preferred_language: (0, languages_1.resolvePreferredLanguage)(freshRow.preferred_language) }
                : freshRow,
        });
    }
    const row = result.rows[0];
    (0, response_1.ok)(res, {
        profile: {
            ...row,
            preferred_language: (0, languages_1.resolvePreferredLanguage)(row.preferred_language),
        },
    });
}));
const ProfileUpdateSchema = zod_1.z.object({
    relation_label: zod_1.z.string().max(50).nullable().optional(),
    proximity: zod_1.z.string().max(50).nullable().optional(),
    involvement_interests: zod_1.z.array(zod_1.z.string()).nullable().optional(),
    avatar_url: zod_1.z.string().nullable().optional(),
    whatsapp_number: zod_1.z.string().max(20).optional().nullable(),
    notify_on_breach: zod_1.z.boolean().optional(),
    notify_on_missed_critical: zod_1.z.boolean().optional(),
    notify_on_sos: zod_1.z.boolean().optional(),
    notify_on_daily_digest: zod_1.z.boolean().optional(),
    digest_frequency: zod_1.z.enum(['DAILY', 'WEEKLY']).optional(),
});
async function fetchJoinedFamilyProfile(userId) {
    const res = await config_1.default.query(`SELECT fp.*, u.name, u.photo_url, u.phone, u.city, u.date_of_birth, u.gender, u.preferred_language
     FROM family_profiles fp JOIN users u ON u.id = fp.user_id
     WHERE fp.user_id = $1`, [userId]);
    const row = res.rows[0];
    return row ? { ...row, preferred_language: (0, languages_1.resolvePreferredLanguage)(row.preferred_language) } : null;
}
async function syncFamilyPrefsToNotificationSettings(userId, updates) {
    const hasDigest = updates.digest_frequency !== undefined || updates.notify_on_daily_digest !== undefined;
    const hasCrit = updates.notify_on_sos !== undefined || updates.notify_on_breach !== undefined;
    if (!hasDigest && !hasCrit)
        return;
    const { getOrCreateNotificationSettings, updateNotificationSettings } = await Promise.resolve().then(() => __importStar(require('../notifications/notification.service')));
    const current = await getOrCreateNotificationSettings(userId);
    const patch = {};
    if (hasDigest) {
        if (updates.notify_on_daily_digest === false) {
            patch.digest_frequency = 'NONE';
        }
        else if (updates.digest_frequency !== undefined) {
            patch.digest_frequency = updates.digest_frequency;
        }
        else if (updates.notify_on_daily_digest === true && current?.digest_frequency === 'NONE') {
            patch.digest_frequency = 'DAILY';
        }
    }
    if (hasCrit) {
        if (updates.notify_on_sos === false) {
            patch.critical_alert_pref = 'NONE';
        }
        else if (updates.notify_on_breach === false) {
            patch.critical_alert_pref = 'SOS_ONLY';
        }
        else if (updates.notify_on_breach === true) {
            patch.critical_alert_pref = 'ALL';
        }
    }
    if (Object.keys(patch).length > 0) {
        await updateNotificationSettings(userId, patch, { skipFamilyMirror: true });
    }
}
router.patch('/profile', (0, authenticate_1.requireRoles)('FAMILY'), (0, response_1.asyncHandler)(async (req, res) => {
    const parsed = ProfileUpdateSchema.parse(req.body);
    const updates = { ...parsed };
    if (updates.whatsapp_number !== undefined) {
        const trimmed = typeof updates.whatsapp_number === 'string' ? updates.whatsapp_number.trim() : '';
        if (!trimmed) {
            updates.whatsapp_number = null;
        }
        else {
            const digits = trimmed.replace(/\D/g, '');
            if (digits.length < 7 || digits.length > 15) {
                throw new AppError_1.AppError('VALIDATION_ERROR', 'WhatsApp number must contain 7 to 15 digits', 422);
            }
            updates.whatsapp_number = trimmed;
        }
    }
    if (updates.involvement_interests === null) {
        updates.involvement_interests = [];
    }
    // Build dynamic SET clause
    const fields = Object.keys(updates).filter((k) => updates[k] !== undefined);
    if (!fields.length)
        return (0, response_1.ok)(res, { updated: false, profile: await fetchJoinedFamilyProfile(req.user.id) });
    try {
        const setClauses = fields.map((f, i) => `${f} = $${i + 2}`).join(', ');
        const values = fields.map((f) => updates[f]);
        await config_1.default.query(`INSERT INTO family_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET ${setClauses}, updated_at = NOW() RETURNING *`, [req.user.id, ...values]);
        await config_1.default.query(`UPDATE users SET onboarding_complete = TRUE, updated_at = NOW() WHERE id = $1 AND NULLIF(TRIM(name), '') IS NOT NULL`, [req.user.id]);
        await syncFamilyPrefsToNotificationSettings(req.user.id, updates).catch(() => undefined);
        (0, response_1.ok)(res, { profile: await fetchJoinedFamilyProfile(req.user.id) });
    }
    catch (err) {
        console.warn('[family.router] Full family_profiles update failed, falling back to core columns:', err?.message);
        const coreUpdates = {};
        if (updates.whatsapp_number !== undefined)
            coreUpdates.whatsapp_number = updates.whatsapp_number;
        if (updates.digest_frequency !== undefined)
            coreUpdates.digest_frequency = updates.digest_frequency;
        if (updates.notify_on_daily_digest !== undefined)
            coreUpdates.notification_digest_enabled = updates.notify_on_daily_digest;
        const coreFields = Object.keys(coreUpdates);
        if (coreFields.length > 0) {
            const setClauses = coreFields.map((f, i) => `${f} = $${i + 2}`).join(', ');
            const values = coreFields.map((f) => coreUpdates[f]);
            await config_1.default.query(`INSERT INTO family_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET ${setClauses}, updated_at = NOW() RETURNING *`, [req.user.id, ...values]);
            await config_1.default.query(`UPDATE users SET onboarding_complete = TRUE, updated_at = NOW() WHERE id = $1 AND NULLIF(TRIM(name), '') IS NOT NULL`, [req.user.id]);
            await syncFamilyPrefsToNotificationSettings(req.user.id, updates).catch(() => undefined);
            return (0, response_1.ok)(res, { profile: await fetchJoinedFamilyProfile(req.user.id) });
        }
        (0, response_1.ok)(res, { updated: false, profile: await fetchJoinedFamilyProfile(req.user.id) });
    }
}));
exports.default = router;
//# sourceMappingURL=family.router.js.map