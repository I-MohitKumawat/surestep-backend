-- =============================================================================
-- SureStep — Migration 038: Native Push Consolidation, Durable Reminder
-- Scheduler & Delivery Lifecycle Tracking
-- =============================================================================
-- Non-destructive upgrade preserving existing notification_logs and valid
-- multi-device registrations per account while enforcing single-account binding
-- per physical installation/token and adding PostgreSQL-backed scheduling &
-- delivery/receipt audit tables.
-- =============================================================================

-- 1. Device Registry ownership & installation binding
ALTER TABLE device_registry
  ADD COLUMN IF NOT EXISTS installation_id VARCHAR(128),
  ADD COLUMN IF NOT EXISTS transport VARCHAR(20) NOT NULL DEFAULT 'FCM';

-- Infer transport for any historical Expo tokens without destroying valid rows
UPDATE device_registry
SET transport = 'EXPO'
WHERE (device_token LIKE 'ExponentPushToken[%' OR device_token LIKE 'ExpoPushToken[%')
  AND transport <> 'EXPO';

-- Preserve newest binding if the same physical push token was left registered on multiple users
DELETE FROM device_registry older
USING device_registry newer
WHERE older.device_token = newer.device_token
  AND (
    COALESCE(older.last_seen_at, older.created_at) < COALESCE(newer.last_seen_at, newer.created_at)
    OR (
      COALESCE(older.last_seen_at, older.created_at) = COALESCE(newer.last_seen_at, newer.created_at)
      AND older.id < newer.id
    )
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_uq_device_registry_token
  ON device_registry (device_token);

CREATE UNIQUE INDEX IF NOT EXISTS idx_uq_device_registry_installation_transport
  ON device_registry (installation_id, transport)
  WHERE installation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_device_registry_user_transport
  ON device_registry (user_id, transport, last_seen_at DESC);

-- 2. Notification Settings category toggles (explicit, role-compatible persistence)
ALTER TABLE notification_settings
  ADD COLUMN IF NOT EXISTS safety_alerts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS routine_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS care_circle_updates_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS general_updates_enabled BOOLEAN NOT NULL DEFAULT TRUE;

-- 3. Notification Logs delivery lifecycle columns (provider acceptance vs client receipt)
ALTER TABLE notification_logs
  ADD COLUMN IF NOT EXISTS push_dispatched_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS push_accepted_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ;

-- 4. Durable PostgreSQL-backed Notification & Routine Reminder Scheduler Outbox
CREATE TABLE IF NOT EXISTS notification_dispatch_jobs (
  id                UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  dedup_key         VARCHAR(200)  NOT NULL UNIQUE,
  job_kind          VARCHAR(50)   NOT NULL,
  occurrence_id     UUID          REFERENCES routine_occurrences(id) ON DELETE CASCADE,
  patient_id        UUID          REFERENCES users(id) ON DELETE CASCADE,
  recipient_id      UUID          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_type VARCHAR(50)   NOT NULL,
  status            VARCHAR(20)   NOT NULL DEFAULT 'PENDING',
  scheduled_for     TIMESTAMPTZ   NOT NULL,
  attempt_count     INTEGER       NOT NULL DEFAULT 0,
  max_attempts      INTEGER       NOT NULL DEFAULT 3,
  next_attempt_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  last_error        TEXT,
  notification_id   UUID          REFERENCES notification_logs(id) ON DELETE SET NULL,
  dispatched_at     TIMESTAMPTZ,
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_dispatch_job_status CHECK (status IN ('PENDING', 'PROCESSING', 'DISPATCHED', 'SUPPRESSED', 'FAILED'))
);

CREATE INDEX IF NOT EXISTS idx_dispatch_jobs_due
  ON notification_dispatch_jobs (status, next_attempt_at)
  WHERE status IN ('PENDING', 'FAILED');

CREATE INDEX IF NOT EXISTS idx_dispatch_jobs_occurrence
  ON notification_dispatch_jobs (occurrence_id)
  WHERE occurrence_id IS NOT NULL;

-- 5. Per-device Push Dispatch Attempts Ledger
CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
  id                  UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id     UUID          REFERENCES notification_logs(id) ON DELETE CASCADE,
  dispatch_job_id     UUID          REFERENCES notification_dispatch_jobs(id) ON DELETE SET NULL,
  user_id             UUID          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id           UUID          REFERENCES device_registry(id) ON DELETE SET NULL,
  transport           VARCHAR(20)   NOT NULL,
  channel_id          VARCHAR(40),
  status              VARCHAR(20)   NOT NULL,
  provider_message_id TEXT,
  error_code          VARCHAR(100),
  error_message       TEXT,
  attempted_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_delivery_attempts_notification
  ON notification_delivery_attempts (notification_id, attempted_at DESC);

-- 6. Authenticated Idempotent Client Receipt / Open Acknowledgments
CREATE TABLE IF NOT EXISTS notification_receipt_acks (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id UUID        NOT NULL REFERENCES notification_logs(id) ON DELETE CASCADE,
  user_id         UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id VARCHAR(128) NOT NULL DEFAULT 'unknown',
  ack_type        VARCHAR(20) NOT NULL,
  acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_receipt_ack_type CHECK (ack_type IN ('RECEIVED', 'OPENED')),
  CONSTRAINT uq_receipt_ack UNIQUE (notification_id, user_id, installation_id, ack_type)
);

CREATE INDEX IF NOT EXISTS idx_receipt_acks_notification
  ON notification_receipt_acks (notification_id, ack_type);
