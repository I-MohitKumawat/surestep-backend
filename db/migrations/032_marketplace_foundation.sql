-- =============================================================================
-- SureStep — Migration 032: CG-01 Marketplace Foundation (Additive & Non-Destructive)
--
-- Scope:
--  1. caregiver_profiles extensions (headline, optional transportation_mode,
--     explicit directory_visible_consent DEFAULT FALSE, availability_status
--     DEFAULT NULL, schedule_timezone DEFAULT 'Asia/Kolkata', publication_review_status)
--  2. caregiver_services (private drafts supported before publishing; explicit
--     publish completeness checks; idempotent non-fabricating private draft backfill)
--  3. caregiver_availability_slots (structured recurring weekly slots; no
--     auto-preselected slots; timezone & overnight midnight-span aware)
--  4. care_requirements (non-identifying demand postings; public_visibility_consent
--     DEFAULT FALSE; draft support before publishing; structured care needs)
--  5. saved_opportunities (caregiver bookmarks)
--  6. marketplace_reports (publication abuse reporting & review queue)
--
-- Deferred to CG-02/CG-03: care_applications, Care Circle multi-circle / ownership
-- changes, and recruitment-to-circle linkage columns.
-- =============================================================================

-- ─── 1. caregiver_profiles Extensions ─────────────────────────────────────────

ALTER TABLE caregiver_profiles
  ADD COLUMN IF NOT EXISTS headline VARCHAR(140) NULL,
  ADD COLUMN IF NOT EXISTS transportation_mode VARCHAR(30) NULL,
  ADD COLUMN IF NOT EXISTS directory_visible_consent BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS directory_consent_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS availability_status VARCHAR(20) NULL,
  ADD COLUMN IF NOT EXISTS schedule_timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN IF NOT EXISTS publication_review_status VARCHAR(30) NOT NULL DEFAULT 'ACTIVE';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_transportation_mode') THEN
    ALTER TABLE caregiver_profiles
      ADD CONSTRAINT chk_cg_transportation_mode
      CHECK (transportation_mode IS NULL OR transportation_mode IN ('OWN_VEHICLE', 'PUBLIC_TRANSPORT', 'NONE'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_availability_status') THEN
    ALTER TABLE caregiver_profiles
      ADD CONSTRAINT chk_cg_availability_status
      CHECK (availability_status IS NULL OR availability_status IN ('AVAILABLE', 'LIMITED', 'PAUSED'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_pub_review_status') THEN
    ALTER TABLE caregiver_profiles
      ADD CONSTRAINT chk_cg_pub_review_status
      CHECK (publication_review_status IN ('ACTIVE', 'FLAGGED', 'UNDER_REVIEW', 'SUSPENDED'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_cg_profiles_consent_active
  ON caregiver_profiles (directory_visible_consent, availability_status)
  WHERE directory_visible_consent = TRUE;

-- ─── 2. caregiver_services ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS caregiver_services (
  id                         UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
  caregiver_id               UUID           NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title                      VARCHAR(120)   NULL,
  service_role               VARCHAR(50)    NULL,
  summary                    VARCHAR(600)   NULL,
  capabilities               TEXT[]         NOT NULL DEFAULT '{}',
  specializations            TEXT[]         NOT NULL DEFAULT '{}',
  schedule_types             TEXT[]         NOT NULL DEFAULT '{}',
  supported_shifts           TEXT[]         NOT NULL DEFAULT '{}',
  rate_type                  VARCHAR(10)    NULL,
  rate_amount_inr            NUMERIC(10,2)  NULL,
  secondary_rate_type        VARCHAR(10)    NULL,
  secondary_rate_amount_inr  NUMERIC(10,2)  NULL,
  service_city               VARCHAR(100)   NULL,
  service_radius_km          INTEGER        NULL,
  is_published               BOOLEAN        NOT NULL DEFAULT FALSE,
  published_at               TIMESTAMPTZ    NULL,
  publication_review_status  VARCHAR(30)    NOT NULL DEFAULT 'PENDING_AUTO_CHECK',
  archived_at                TIMESTAMPTZ    NULL,
  created_at                 TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
  updated_at                 TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_service_rate_type') THEN
    ALTER TABLE caregiver_services
      ADD CONSTRAINT chk_cg_service_rate_type
      CHECK (rate_type IS NULL OR rate_type IN ('HOURLY', 'DAILY'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_service_rate_amt') THEN
    ALTER TABLE caregiver_services
      ADD CONSTRAINT chk_cg_service_rate_amt
      CHECK (rate_amount_inr IS NULL OR (rate_amount_inr > 0 AND rate_amount_inr <= 100000));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_service_sec_rate_type') THEN
    ALTER TABLE caregiver_services
      ADD CONSTRAINT chk_cg_service_sec_rate_type
      CHECK (
        secondary_rate_type IS NULL
        OR (
          secondary_rate_type IN ('HOURLY', 'DAILY')
          AND rate_type IS NOT NULL
          AND secondary_rate_type <> rate_type
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_service_sec_rate_amt') THEN
    ALTER TABLE caregiver_services
      ADD CONSTRAINT chk_cg_service_sec_rate_amt
      CHECK (secondary_rate_amount_inr IS NULL OR (secondary_rate_amount_inr > 0 AND secondary_rate_amount_inr <= 100000));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_service_rate_pairs') THEN
    ALTER TABLE caregiver_services
      ADD CONSTRAINT chk_cg_service_rate_pairs
      CHECK (
        (rate_type IS NULL) = (rate_amount_inr IS NULL)
        AND (secondary_rate_type IS NULL) = (secondary_rate_amount_inr IS NULL)
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_service_radius') THEN
    ALTER TABLE caregiver_services
      ADD CONSTRAINT chk_cg_service_radius
      CHECK (service_radius_km IS NULL OR (service_radius_km BETWEEN 1 AND 200));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_service_pub_review_status') THEN
    ALTER TABLE caregiver_services
      ADD CONSTRAINT chk_cg_service_pub_review_status
      CHECK (publication_review_status IN ('PENDING_AUTO_CHECK', 'APPROVED', 'FLAGGED', 'UNDER_REVIEW', 'SUSPENDED'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_service_publish_ready') THEN
    ALTER TABLE caregiver_services
      ADD CONSTRAINT chk_cg_service_publish_ready
      CHECK (
        is_published = FALSE OR (
          title IS NOT NULL AND char_length(trim(title)) BETWEEN 4 AND 120
          AND service_role IS NOT NULL AND char_length(trim(service_role)) > 0
          AND summary IS NOT NULL AND char_length(trim(summary)) BETWEEN 15 AND 600
          AND cardinality(capabilities) >= 1
          AND cardinality(schedule_types) >= 1
          AND cardinality(supported_shifts) >= 1
          AND rate_type IN ('HOURLY', 'DAILY')
          AND rate_amount_inr IS NOT NULL AND rate_amount_inr > 0 AND rate_amount_inr <= 100000
          AND service_city IS NOT NULL AND char_length(trim(service_city)) > 0
          AND service_radius_km BETWEEN 1 AND 200
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_cg_services_caregiver_active
  ON caregiver_services (caregiver_id)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_cg_services_public_search
  ON caregiver_services (service_role, rate_type, rate_amount_inr)
  WHERE is_published = TRUE AND archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_cg_services_caps_gin
  ON caregiver_services USING GIN (capabilities);

CREATE INDEX IF NOT EXISTS idx_cg_services_specs_gin
  ON caregiver_services USING GIN (specializations);

CREATE INDEX IF NOT EXISTS idx_cg_services_shifts_gin
  ON caregiver_services USING GIN (supported_shifts);

CREATE INDEX IF NOT EXISTS idx_cg_services_city_lower
  ON caregiver_services (LOWER(service_city))
  WHERE is_published = TRUE AND archived_at IS NULL;

-- ─── 3. caregiver_availability_slots ──────────────────────────────────────────

CREATE TABLE IF NOT EXISTS caregiver_availability_slots (
  id                UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  caregiver_id      UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_of_week       SMALLINT     NOT NULL,
  shift_code        VARCHAR(30)  NOT NULL,
  start_time_local  TIME         NULL,
  end_time_local    TIME         NULL,
  spans_midnight    BOOLEAN      NOT NULL DEFAULT FALSE,
  timezone          VARCHAR(64)  NOT NULL DEFAULT 'Asia/Kolkata',
  is_active         BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_avail_day_of_week') THEN
    ALTER TABLE caregiver_availability_slots
      ADD CONSTRAINT chk_cg_avail_day_of_week
      CHECK (day_of_week BETWEEN 0 AND 6);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cg_avail_time_pair') THEN
    ALTER TABLE caregiver_availability_slots
      ADD CONSTRAINT chk_cg_avail_time_pair
      CHECK ((start_time_local IS NULL) = (end_time_local IS NULL));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_cg_avail_day_shift') THEN
    ALTER TABLE caregiver_availability_slots
      ADD CONSTRAINT uq_cg_avail_day_shift UNIQUE (caregiver_id, day_of_week, shift_code);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_cg_avail_lookup
  ON caregiver_availability_slots (day_of_week, shift_code, caregiver_id)
  WHERE is_active = TRUE;

-- ─── 4. care_requirements ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS care_requirements (
  id                           UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id                   UUID           NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  circle_id                    UUID           NULL REFERENCES care_circles(id) ON DELETE SET NULL,
  posted_by                    UUID           NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title                        VARCHAR(140)   NULL,
  care_summary                 VARCHAR(1000)  NULL,
  city                         VARCHAR(100)   NULL,
  general_area                 VARCHAR(100)   NULL,
  preferred_role               VARCHAR(50)    NULL,
  dementia_experience_required BOOLEAN        NOT NULL DEFAULT FALSE,
  support_needs                TEXT[]         NOT NULL DEFAULT '{}',
  schedule_type                VARCHAR(20)    NULL,
  requested_shifts             TEXT[]         NULL,
  days_of_week                 INT[]          NULL,
  start_date                   DATE           NULL,
  end_date                     DATE           NULL,
  schedule_timezone            VARCHAR(64)    NOT NULL DEFAULT 'Asia/Kolkata',
  required_capabilities        TEXT[]         NOT NULL DEFAULT '{}',
  preferred_languages          TEXT[]         NOT NULL DEFAULT '{}',
  budget_type                  VARCHAR(10)    NULL,
  budget_min_inr               NUMERIC(10,2)  NULL,
  budget_max_inr               NUMERIC(10,2)  NULL,
  status                       VARCHAR(20)    NOT NULL DEFAULT 'DRAFT',
  public_visibility_consent    BOOLEAN        NOT NULL DEFAULT FALSE,
  consent_granted_at           TIMESTAMPTZ    NULL,
  publication_review_status    VARCHAR(30)    NOT NULL DEFAULT 'PENDING_AUTO_CHECK',
  closed_reason                VARCHAR(64)    NULL,
  closed_at                    TIMESTAMPTZ    NULL,
  created_at                   TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
  updated_at                   TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_care_reqmt_schedule_type') THEN
    ALTER TABLE care_requirements
      ADD CONSTRAINT chk_care_reqmt_schedule_type
      CHECK (schedule_type IS NULL OR schedule_type IN ('RECURRING', 'DATE_RANGE', 'FLEXIBLE', 'ONE_TIME'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_care_reqmt_days_of_week') THEN
    ALTER TABLE care_requirements
      ADD CONSTRAINT chk_care_reqmt_days_of_week
      CHECK (days_of_week IS NULL OR days_of_week <@ ARRAY[0,1,2,3,4,5,6]::INT[]);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_care_reqmt_dates') THEN
    ALTER TABLE care_requirements
      ADD CONSTRAINT chk_care_reqmt_dates
      CHECK (end_date IS NULL OR (start_date IS NOT NULL AND end_date >= start_date));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_care_reqmt_budget_type') THEN
    ALTER TABLE care_requirements
      ADD CONSTRAINT chk_care_reqmt_budget_type
      CHECK (budget_type IS NULL OR budget_type IN ('HOURLY', 'DAILY'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_care_reqmt_budget_min') THEN
    ALTER TABLE care_requirements
      ADD CONSTRAINT chk_care_reqmt_budget_min
      CHECK (budget_min_inr IS NULL OR (budget_min_inr > 0 AND budget_min_inr <= 100000));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_care_reqmt_budget_max') THEN
    ALTER TABLE care_requirements
      ADD CONSTRAINT chk_care_reqmt_budget_max
      CHECK (
        budget_max_inr IS NULL OR (
          budget_max_inr > 0
          AND budget_max_inr <= 100000
          AND (budget_min_inr IS NULL OR budget_max_inr >= budget_min_inr)
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_care_reqmt_status') THEN
    ALTER TABLE care_requirements
      ADD CONSTRAINT chk_care_reqmt_status
      CHECK (status IN ('DRAFT', 'OPEN', 'PAUSED', 'FILLED', 'CLOSED'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_care_reqmt_pub_review_status') THEN
    ALTER TABLE care_requirements
      ADD CONSTRAINT chk_care_reqmt_pub_review_status
      CHECK (publication_review_status IN ('PENDING_AUTO_CHECK', 'APPROVED', 'FLAGGED', 'UNDER_REVIEW', 'REMOVED'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_care_reqmt_publish_ready') THEN
    ALTER TABLE care_requirements
      ADD CONSTRAINT chk_care_reqmt_publish_ready
      CHECK (
        status = 'DRAFT' OR (
          public_visibility_consent = TRUE
          AND title IS NOT NULL AND char_length(trim(title)) BETWEEN 4 AND 140
          AND care_summary IS NOT NULL AND char_length(trim(care_summary)) BETWEEN 15 AND 1000
          AND city IS NOT NULL AND char_length(trim(city)) > 0
          AND schedule_type IN ('RECURRING', 'DATE_RANGE', 'FLEXIBLE', 'ONE_TIME')
          AND cardinality(required_capabilities) >= 1
          AND budget_type IN ('HOURLY', 'DAILY')
          AND budget_max_inr IS NOT NULL AND budget_max_inr > 0
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_care_reqmt_open_search
  ON care_requirements (schedule_type, budget_type, budget_max_inr, created_at DESC)
  WHERE status = 'OPEN' AND public_visibility_consent = TRUE;

CREATE INDEX IF NOT EXISTS idx_care_reqmt_patient
  ON care_requirements (patient_id, status);

CREATE INDEX IF NOT EXISTS idx_care_reqmt_circle
  ON care_requirements (circle_id, status)
  WHERE circle_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_care_reqmt_caps_gin
  ON care_requirements USING GIN (required_capabilities);

CREATE INDEX IF NOT EXISTS idx_care_reqmt_shifts_gin
  ON care_requirements USING GIN (requested_shifts);

CREATE INDEX IF NOT EXISTS idx_care_reqmt_langs_gin
  ON care_requirements USING GIN (preferred_languages);

CREATE INDEX IF NOT EXISTS idx_care_reqmt_needs_gin
  ON care_requirements USING GIN (support_needs);

CREATE INDEX IF NOT EXISTS idx_care_reqmt_city_lower
  ON care_requirements (LOWER(city))
  WHERE status = 'OPEN';

-- ─── 5. saved_opportunities ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS saved_opportunities (
  caregiver_id    UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requirement_id  UUID         NOT NULL REFERENCES care_requirements(id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  PRIMARY KEY (caregiver_id, requirement_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_opp_caregiver
  ON saved_opportunities (caregiver_id, created_at DESC);

-- ─── 6. marketplace_reports (Abuse-Prevention & Moderation Safeguard) ─────────

CREATE TABLE IF NOT EXISTS marketplace_reports (
  id           UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id  UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type  VARCHAR(30)  NOT NULL,
  target_id    UUID         NOT NULL,
  reason_code  VARCHAR(40)  NOT NULL,
  details      VARCHAR(500) NULL,
  status       VARCHAR(20)  NOT NULL DEFAULT 'OPEN',
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_mkt_report_target_type') THEN
    ALTER TABLE marketplace_reports
      ADD CONSTRAINT chk_mkt_report_target_type
      CHECK (target_type IN ('CAREGIVER_PROFILE', 'CAREGIVER_SERVICE', 'CARE_REQUIREMENT'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_mkt_report_reason') THEN
    ALTER TABLE marketplace_reports
      ADD CONSTRAINT chk_mkt_report_reason
      CHECK (reason_code IN ('CONTAINS_CONTACT_INFO', 'CONTAINS_PII_PHI', 'SPAM_SCAM', 'INAPPROPRIATE_CONTENT', 'MISLEADING_CLAIMS', 'OTHER'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_mkt_report_status') THEN
    ALTER TABLE marketplace_reports
      ADD CONSTRAINT chk_mkt_report_status
      CHECK (status IN ('OPEN', 'REVIEWED', 'DISMISSED'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_mkt_report_reporter_target') THEN
    ALTER TABLE marketplace_reports
      ADD CONSTRAINT uq_mkt_report_reporter_target UNIQUE (reporter_id, target_type, target_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_mkt_reports_target
  ON marketplace_reports (target_type, target_id, status);

-- ─── 7. Idempotent Non-Fabricating Private Draft Backfill ─────────────────────
-- Preserves all existing records. NEVER treats legacy is_discoverable = TRUE as
-- directory_visible_consent = TRUE. NEVER fabricates missing titles, prices,
-- bios, or availability slots.

INSERT INTO caregiver_services (
  caregiver_id,
  title,
  service_role,
  summary,
  capabilities,
  specializations,
  schedule_types,
  supported_shifts,
  rate_type,
  rate_amount_inr,
  secondary_rate_type,
  secondary_rate_amount_inr,
  service_city,
  service_radius_km,
  is_published,
  published_at,
  publication_review_status
)
SELECT
  cp.user_id,
  NULL,
  NULLIF(TRIM(cp.professional_role), ''),
  LEFT(NULLIF(TRIM(cp.bio), ''), 600),
  COALESCE(cp.care_capabilities, '{}'),
  COALESCE(cp.specializations, '{}'),
  '{}'::TEXT[],
  COALESCE(cp.availability_types, '{}'),
  CASE
    WHEN cp.hourly_rate IS NOT NULL AND cp.hourly_rate > 0 AND cp.hourly_rate <= 100000 THEN 'HOURLY'
    WHEN cp.daily_rate IS NOT NULL AND cp.daily_rate > 0 AND cp.daily_rate <= 100000 THEN 'DAILY'
    ELSE NULL
  END,
  CASE
    WHEN cp.hourly_rate IS NOT NULL AND cp.hourly_rate > 0 AND cp.hourly_rate <= 100000 THEN cp.hourly_rate
    WHEN cp.daily_rate IS NOT NULL AND cp.daily_rate > 0 AND cp.daily_rate <= 100000 THEN cp.daily_rate
    ELSE NULL
  END,
  CASE
    WHEN cp.hourly_rate IS NOT NULL AND cp.hourly_rate > 0 AND cp.hourly_rate <= 100000
     AND cp.daily_rate IS NOT NULL AND cp.daily_rate > 0 AND cp.daily_rate <= 100000 THEN 'DAILY'
    ELSE NULL
  END,
  CASE
    WHEN cp.hourly_rate IS NOT NULL AND cp.hourly_rate > 0 AND cp.hourly_rate <= 100000
     AND cp.daily_rate IS NOT NULL AND cp.daily_rate > 0 AND cp.daily_rate <= 100000 THEN cp.daily_rate
    ELSE NULL
  END,
  NULLIF(TRIM(COALESCE(NULLIF(TRIM(cp.service_city), ''), u.city)), ''),
  CASE
    WHEN cp.service_radius_km BETWEEN 1 AND 200 THEN cp.service_radius_km
    ELSE NULL
  END,
  FALSE,
  NULL,
  'PENDING_AUTO_CHECK'
FROM caregiver_profiles cp
JOIN users u ON u.id = cp.user_id
WHERE u.role = 'CAREGIVER'
  AND NOT EXISTS (
    SELECT 1 FROM caregiver_services cs WHERE cs.caregiver_id = cp.user_id
  )
  AND (
    NULLIF(TRIM(cp.professional_role), '') IS NOT NULL
    OR NULLIF(TRIM(cp.bio), '') IS NOT NULL
    OR (cp.hourly_rate IS NOT NULL AND cp.hourly_rate > 0 AND cp.hourly_rate <= 100000)
    OR (cp.daily_rate IS NOT NULL AND cp.daily_rate > 0 AND cp.daily_rate <= 100000)
    OR cardinality(cp.care_capabilities) > 0
    OR cardinality(cp.specializations) > 0
    OR cardinality(cp.availability_types) > 0
    OR NULLIF(TRIM(COALESCE(cp.service_city, u.city)), '') IS NOT NULL
  );
