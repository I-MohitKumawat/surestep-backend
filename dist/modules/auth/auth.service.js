"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.provisionUser = provisionUser;
exports.registerDevice = registerDevice;
exports.getUserDevices = getUserDevices;
const config_1 = __importDefault(require("../../db/config"));
const drizzle_1 = require("../../db/drizzle");
const drizzle_orm_1 = require("drizzle-orm");
const AppError_1 = require("../../shared/errors/AppError");
const languages_1 = require("../../shared/constants/languages");
const VALID_PROVISION_ROLES = new Set(['PATIENT', 'CAREGIVER', 'FAMILY']);
/**
 * Creates the in-app user row after Firebase sign-in.
 * Idempotent and transactional — preserves established roles and avoids race corruption.
 */
async function provisionUser(input) {
    const { firebaseUid, email, name, role, phone, preferred_language } = input;
    const effectiveRole = role && VALID_PROVISION_ROLES.has(role) ? role : 'PATIENT';
    if (role && !VALID_PROVISION_ROLES.has(role)) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Unsupported role for account provisioning', 400);
    }
    const normalizedLanguage = (0, languages_1.resolvePreferredLanguage)(preferred_language);
    const client = await config_1.default.connect();
    try {
        await client.query('BEGIN');
        // Idempotent: return existing active row if already provisioned
        const existing = await client.query('SELECT * FROM users WHERE firebase_uid = $1 AND is_active = TRUE AND deleted_at IS NULL FOR UPDATE', [firebaseUid]);
        if (existing.rows[0]) {
            const existingUser = existing.rows[0];
            await client.query('COMMIT');
            return {
                ...existingUser,
                preferred_language: (0, languages_1.resolvePreferredLanguage)(existingUser.preferred_language),
            };
        }
        // Verified phone re-link check for active accounts (never elevate role on existing user)
        if (phone) {
            const phoneCheck = await client.query('SELECT * FROM users WHERE phone = $1 AND is_active = TRUE AND deleted_at IS NULL FOR UPDATE', [phone]);
            if (phoneCheck.rows[0]) {
                const existingUser = phoneCheck.rows[0];
                const targetRole = existingUser.role || effectiveRole;
                const updateResult = await client.query(`UPDATE users 
           SET firebase_uid = $1, role = $2, name = COALESCE(NULLIF(name, ''), $3), email = COALESCE(email, $4), updated_at = NOW() 
           WHERE id = $5 
           RETURNING *`, [firebaseUid, targetRole, name, email ?? null, existingUser.id]);
                const user = updateResult.rows[0];
                if (targetRole === 'PATIENT') {
                    await client.query('INSERT INTO patient_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
                    await client.query('INSERT INTO patient_states (patient_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
                }
                else if (targetRole === 'CAREGIVER') {
                    await client.query('INSERT INTO caregiver_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
                }
                else if (targetRole === 'FAMILY') {
                    await client.query('INSERT INTO family_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
                }
                await client.query('COMMIT');
                return {
                    ...user,
                    preferred_language: (0, languages_1.resolvePreferredLanguage)(user.preferred_language),
                };
            }
        }
        const result = await client.query(`INSERT INTO users (firebase_uid, email, name, role, phone, preferred_language)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`, [firebaseUid, email ?? null, name, effectiveRole, phone ?? null, normalizedLanguage]);
        const user = result.rows[0];
        if (effectiveRole === 'PATIENT') {
            await client.query('INSERT INTO patient_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
            await client.query('INSERT INTO patient_states (patient_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
        }
        else if (effectiveRole === 'CAREGIVER') {
            await client.query('INSERT INTO caregiver_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
        }
        else if (effectiveRole === 'FAMILY') {
            await client.query('INSERT INTO family_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
        }
        await client.query('COMMIT');
        return {
            ...user,
            preferred_language: (0, languages_1.resolvePreferredLanguage)(user.preferred_language),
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
/**
 * Registers or updates a device FCM token for push notifications.
 */
async function registerDevice(userId, data) {
    const result = await config_1.default.query(`INSERT INTO device_registry (user_id, device_type, device_token, device_name, os_version, app_version, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (user_id, device_token) DO UPDATE
       SET last_seen_at = NOW(),
           app_version  = EXCLUDED.app_version,
           os_version   = EXCLUDED.os_version
     RETURNING *`, [userId, data.device_type, data.device_token, data.device_name ?? null, data.os_version ?? null, data.app_version ?? null]);
    return result.rows[0];
}
/**
 * Lists all registered devices for a user using Drizzle ORM.
 */
async function getUserDevices(userId) {
    return drizzle_1.db
        .select()
        .from(drizzle_1.deviceRegistry)
        .where((0, drizzle_orm_1.eq)(drizzle_1.deviceRegistry.userId, userId))
        .orderBy((0, drizzle_orm_1.desc)(drizzle_1.deviceRegistry.lastSeenAt));
}
//# sourceMappingURL=auth.service.js.map