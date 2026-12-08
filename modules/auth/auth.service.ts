import pool from '../../db/config';
import { db, deviceRegistry } from '../../db/drizzle';
import { eq, desc } from 'drizzle-orm';
import { AppError } from '../../shared/errors/AppError';
import { resolveAppLocale, resolvePreferredLanguage } from '../../shared/constants/languages';
import { User } from '../../shared/types';

interface ProvisionInput {
  firebaseUid: string;
  email?: string;
  name: string;
  role?: string;
  phone?: string;
  preferred_language?: string;
  app_locale?: string;
}

const VALID_PROVISION_ROLES = new Set(['PATIENT', 'CAREGIVER', 'FAMILY']);

/**
 * Creates the in-app user row after Firebase sign-in.
 * Idempotent and transactional — preserves established roles and avoids race corruption.
 */
export async function provisionUser(input: ProvisionInput): Promise<User> {
  const { firebaseUid, email, name, role, phone, preferred_language, app_locale } = input;
  const effectiveRole = role && VALID_PROVISION_ROLES.has(role) ? role : 'PATIENT';
  if (role && !VALID_PROVISION_ROLES.has(role)) {
    throw new AppError('VALIDATION_ERROR', 'Unsupported role for account provisioning', 400);
  }

  const normalizedLanguage = resolvePreferredLanguage(preferred_language);
  const normalizedLocale = resolveAppLocale(app_locale ?? preferred_language);
  const explicitAppLocale = app_locale ? resolveAppLocale(app_locale) : null;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Idempotent: return existing active row if already provisioned
    const existing = await client.query(
      'SELECT * FROM users WHERE firebase_uid = $1 AND is_active = TRUE AND deleted_at IS NULL FOR UPDATE',
      [firebaseUid],
    );
    if (existing.rows[0]) {
      const existingUser = existing.rows[0] as User;
      await client.query('COMMIT');
      return {
        ...existingUser,
        preferred_language: resolvePreferredLanguage(existingUser.preferred_language),
        app_locale: resolveAppLocale(existingUser.app_locale),
      };
    }

    // Verified phone re-link check for active accounts (never elevate role on existing user)
    if (phone) {
      const phoneCheck = await client.query(
        'SELECT * FROM users WHERE phone = $1 AND is_active = TRUE AND deleted_at IS NULL FOR UPDATE',
        [phone],
      );
      if (phoneCheck.rows[0]) {
        const existingUser = phoneCheck.rows[0];
        const targetRole = existingUser.role || effectiveRole;

        const updateResult = await client.query(
          `UPDATE users 
           SET firebase_uid = $1,
               role = $2,
               name = COALESCE(NULLIF(name, ''), $3),
               email = COALESCE(email, $4),
               app_locale = COALESCE($6, app_locale),
               updated_at = NOW() 
           WHERE id = $5 
           RETURNING *`,
          [firebaseUid, targetRole, name, email ?? null, existingUser.id, explicitAppLocale],
        );

        const user = updateResult.rows[0] as User;

        if (targetRole === 'PATIENT') {
          await client.query('INSERT INTO patient_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
          await client.query('INSERT INTO patient_states (patient_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
        } else if (targetRole === 'CAREGIVER') {
          await client.query('INSERT INTO caregiver_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
        } else if (targetRole === 'FAMILY') {
          await client.query('INSERT INTO family_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
        }

        await client.query('COMMIT');
        return {
          ...user,
          preferred_language: resolvePreferredLanguage(user.preferred_language),
          app_locale: resolveAppLocale(user.app_locale),
        };
      }
    }

    const result = await client.query(
      `INSERT INTO users (firebase_uid, email, name, role, phone, preferred_language, app_locale)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [firebaseUid, email ?? null, name, effectiveRole, phone ?? null, normalizedLanguage, normalizedLocale],
    );

    const user = result.rows[0] as User;

    if (effectiveRole === 'PATIENT') {
      await client.query('INSERT INTO patient_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
      await client.query('INSERT INTO patient_states (patient_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
    } else if (effectiveRole === 'CAREGIVER') {
      await client.query('INSERT INTO caregiver_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
    } else if (effectiveRole === 'FAMILY') {
      await client.query('INSERT INTO family_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
    }

    await client.query('COMMIT');
    return {
      ...user,
      preferred_language: resolvePreferredLanguage(user.preferred_language),
      app_locale: resolveAppLocale(user.app_locale),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Registers or updates a device FCM token for push notifications.
 */
export async function registerDevice(
  userId: string,
  data: {
    device_type: string;
    device_token: string;
    device_name?: string;
    os_version?: string;
    app_version?: string;
  },
) {
  const result = await pool.query(
    `INSERT INTO device_registry (user_id, device_type, device_token, device_name, os_version, app_version, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (user_id, device_token) DO UPDATE
       SET last_seen_at = NOW(),
           app_version  = EXCLUDED.app_version,
           os_version   = EXCLUDED.os_version
     RETURNING *`,
    [userId, data.device_type, data.device_token, data.device_name ?? null, data.os_version ?? null, data.app_version ?? null],
  );
  return result.rows[0];
}

/**
 * Lists all registered devices for a user using Drizzle ORM.
 */
export async function getUserDevices(userId: string) {
  return db
    .select()
    .from(deviceRegistry)
    .where(eq(deviceRegistry.userId, userId))
    .orderBy(desc(deviceRegistry.lastSeenAt));
}
