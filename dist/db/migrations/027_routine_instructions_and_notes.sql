-- Migration 027: Additive structured routine instructions and notes
-- Preserves existing description text for backward compatibility with older clients.

ALTER TABLE routine_definitions
  ADD COLUMN IF NOT EXISTS instructions JSONB NULL,
  ADD COLUMN IF NOT EXISTS notes TEXT NULL;
