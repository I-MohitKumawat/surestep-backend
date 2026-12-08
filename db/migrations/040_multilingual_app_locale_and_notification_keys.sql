-- ============================================================================
-- Migration 040: Independent UI/Notification Locale & Notification Metadata
-- ============================================================================
-- Preserves users.preferred_language, caregiver_profiles.languages_spoken,
-- care_requirements.preferred_languages, and patient communication_preferences.
-- Adds:
--   1. users.app_locale (validated locale with Phase 1 backfill & 'en' fallback)
--   2. patient_profiles.additional_languages (persists Patient onboarding choices)
--   3. notification_logs.title_key, body_key, template_params (additive, preserves history)

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS app_locale VARCHAR(10) NOT NULL DEFAULT 'en';

-- Backfill Phase 1 released locales ('en', 'kn', 'hi') from existing preferred_language.
-- Unfinished or unrecognized locales safely fall back to 'en' while leaving
-- users.preferred_language untouched.
UPDATE users
SET app_locale = CASE
  WHEN LOWER(TRIM(preferred_language)) IN ('kn', 'kannada', 'ಕನ್ನಡ') THEN 'kn'
  WHEN LOWER(TRIM(preferred_language)) IN ('hi', 'hindi', 'हिंदी', 'हिन्दी') THEN 'hi'
  ELSE 'en'
END
WHERE app_locale = 'en'
  AND preferred_language IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_app_locale_valid'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT chk_users_app_locale_valid
      CHECK (app_locale IN ('en', 'hi', 'kn', 'ta', 'te', 'ml', 'mr', 'bn'));
  END IF;
END $$;

ALTER TABLE patient_profiles
  ADD COLUMN IF NOT EXISTS additional_languages TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE notification_logs
  ADD COLUMN IF NOT EXISTS title_key TEXT,
  ADD COLUMN IF NOT EXISTS body_key TEXT,
  ADD COLUMN IF NOT EXISTS template_params JSONB NOT NULL DEFAULT '{}'::jsonb;
