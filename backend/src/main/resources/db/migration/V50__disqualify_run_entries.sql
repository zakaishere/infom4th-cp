ALTER TABLE run_entries
    ADD COLUMN IF NOT EXISTS disqualified_at timestamptz,
    ADD COLUMN IF NOT EXISTS disqualified_by uuid REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS disqualification_reason text;

CREATE INDEX IF NOT EXISTS idx_run_entries_run_active
    ON run_entries(run_id)
    WHERE disqualified_at IS NULL;
