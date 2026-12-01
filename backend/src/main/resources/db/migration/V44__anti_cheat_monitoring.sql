-- Advanced anti-cheat & live monitoring:
-- 1. Extend fullscreen_events with tab-hidden, external-paste, multi-session conflict, and metadata/problem_slot.
-- 2. Track active browser sessions (presence heartbeat + multi-device/multi-IP conflict detection).
-- 3. Store jury review/triage status & notes per team/entrant.

ALTER TABLE fullscreen_events DROP CONSTRAINT IF EXISTS fullscreen_events_kind_check;
ALTER TABLE fullscreen_events ADD CONSTRAINT fullscreen_events_kind_check
    CHECK (kind IN ('LEFT_FULLSCREEN', 'LOST_FOCUS', 'TAB_HIDDEN', 'FULLSCREEN_REFUSED', 'LARGE_PASTE', 'SESSION_CONFLICT'));

ALTER TABLE fullscreen_events DROP CONSTRAINT IF EXISTS fullscreen_events_reason_check;
ALTER TABLE fullscreen_events ADD CONSTRAINT fullscreen_events_reason_check
    CHECK (reason IN ('EXITED', 'PAGE_RELOAD', 'EXIT_BUTTON', 'OTHER_WINDOW', 'BROWSER_REFUSED', 'TAB_SWITCH', 'EXTERNAL_PASTE', 'MULTI_DEVICE'));

ALTER TABLE fullscreen_events
    ADD COLUMN IF NOT EXISTS problem_slot integer,
    ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS fullscreen_events_entry ON fullscreen_events(run_id, entry_id, left_at DESC);

CREATE TABLE IF NOT EXISTS contest_presence_sessions (
    run_id uuid NOT NULL REFERENCES contest_runs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id uuid NOT NULL REFERENCES run_entries(id) ON DELETE CASCADE,
    session_id varchar(64) NOT NULL,
    ip_address varchar(64) NOT NULL DEFAULT '',
    user_agent varchar(255) NOT NULL DEFAULT '',
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (run_id, user_id, session_id)
);

CREATE INDEX IF NOT EXISTS contest_presence_run_user ON contest_presence_sessions(run_id, user_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS contest_presence_run_entry ON contest_presence_sessions(run_id, entry_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS contest_monitoring_reviews (
    run_id uuid NOT NULL REFERENCES contest_runs(id) ON DELETE CASCADE,
    entry_id uuid NOT NULL REFERENCES run_entries(id) ON DELETE CASCADE,
    status varchar(16) NOT NULL DEFAULT 'UNREVIEWED' CHECK (status IN ('UNREVIEWED', 'WATCHING', 'CLEARED', 'FLAGGED')),
    note text NOT NULL DEFAULT '',
    updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (run_id, entry_id)
);
