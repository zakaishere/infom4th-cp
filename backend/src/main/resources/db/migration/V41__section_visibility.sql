-- Which participant-facing sections the arena shows. Turning one off hides it from the menu and
-- refuses its pages to participants; nothing is deleted, and staff keep access to prepare content.
CREATE TABLE section_visibility (
    section varchar(24) PRIMARY KEY CHECK (section IN ('problem_set','td','missions','duels')),
    enabled boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid REFERENCES users(id)
);
INSERT INTO section_visibility(section) VALUES ('problem_set'),('td'),('missions'),('duels');
