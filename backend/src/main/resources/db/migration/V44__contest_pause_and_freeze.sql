-- Support true clock pause (shifting ends_at on resume and subtracting pause intervals from scoring)
-- and sticky scoreboard freeze timestamps (so extending or ending early never unfreezes or retroactively freezes).
ALTER TABLE contest_runs
    ADD COLUMN IF NOT EXISTS paused_at timestamptz,
    ADD COLUMN IF NOT EXISTS paused_seconds integer NOT NULL DEFAULT 0 CHECK (paused_seconds >= 0),
    ADD COLUMN IF NOT EXISTS frozen_at timestamptz;

CREATE TABLE IF NOT EXISTS contest_run_pauses (
    id bigserial PRIMARY KEY,
    run_id uuid NOT NULL REFERENCES contest_runs(id) ON DELETE CASCADE,
    paused_at timestamptz NOT NULL,
    resumed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_contest_run_pauses_run ON contest_run_pauses(run_id, paused_at);
