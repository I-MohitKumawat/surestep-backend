-- =============================================================================
-- SureStep — Migration 036: Routine Offline Completion & Receipt Timestamps
-- =============================================================================
-- Preserves original client-side offline completion/correction timestamps
-- separately from server receipt timestamps (`server_received_at`) so synced
-- offline completions retain accurate care history without losing auditability.
--
-- Pre-existing rows created before Migration 036 leave `server_received_at`
-- NULL because their original server receipt timestamp was not tracked; no
-- DEFAULT NOW() backfill is applied that would forge migration execution time.
-- =============================================================================

ALTER TABLE routine_completions
  ADD COLUMN IF NOT EXISTS server_received_at TIMESTAMPTZ;

ALTER TABLE routine_completion_events
  ADD COLUMN IF NOT EXISTS server_received_at TIMESTAMPTZ;
