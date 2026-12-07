-- =============================================================================
-- SureStep — Migration 036: Routine Offline Completion & Receipt Timestamps
-- =============================================================================
-- Preserves original client-side offline completion/correction timestamps
-- separately from server receipt timestamps (`server_received_at`) so synced
-- offline completions retain accurate care history without losing auditability.
-- =============================================================================

ALTER TABLE routine_completions
  ADD COLUMN IF NOT EXISTS server_received_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE routine_completion_events
  ADD COLUMN IF NOT EXISTS server_received_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
