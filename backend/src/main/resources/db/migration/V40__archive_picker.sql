-- Lightweight, text-only catalog of archive problems and per-admin picks.
-- Secret tests are never stored here; the import endpoint whitelists fields.
CREATE TABLE archive_catalog_problems (
    problem_id varchar(64) PRIMARY KEY,
    title text NOT NULL CHECK (btrim(title) <> ''),
    source_contest text NOT NULL CHECK (btrim(source_contest) <> ''),
    local_path text NOT NULL CHECK (btrim(local_path) <> ''),
    estimated_tier varchar(16) NOT NULL CHECK (estimated_tier IN
        ('SUPER_EASY', 'EASY', 'MEDIUM', 'HARD', 'UNRATED')),
    solution_lines integer NOT NULL CHECK (solution_lines >= 0),
    test_count integer NOT NULL CHECK (test_count >= 0),
    test_size_kb numeric(12,1) NOT NULL CHECK (test_size_kb >= 0),
    statement_text text NOT NULL CHECK (btrim(statement_text) <> ''),
    samples jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(samples) = 'array'),
    imported_at timestamptz NOT NULL DEFAULT now(),
    imported_by uuid REFERENCES users(id)
);
CREATE INDEX archive_catalog_source ON archive_catalog_problems(source_contest, title);
CREATE INDEX archive_catalog_tier ON archive_catalog_problems(estimated_tier);

CREATE TABLE archive_picker_picks (
    problem_id varchar(64) NOT NULL REFERENCES archive_catalog_problems(problem_id) ON DELETE CASCADE,
    admin_user_id uuid NOT NULL REFERENCES users(id),
    selected_tier varchar(16) NOT NULL CHECK (selected_tier IN
        ('SUPER_EASY', 'EASY', 'MEDIUM', 'HARD', 'UNRATED')),
    note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (problem_id, admin_user_id)
);
CREATE INDEX archive_picks_admin ON archive_picker_picks(admin_user_id, created_at DESC);
