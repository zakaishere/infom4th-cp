-- Published contests keep an editable front page: the name, description, rules, cover image
-- and colour theme can still change until the official run starts, even though the problem
-- snapshot is sealed. Configuration (duration, mode, scoring, languages, problems) stays
-- immutable once published.
ALTER TABLE competitions
    ADD COLUMN cover_url text CHECK (
        cover_url IS NULL OR (
            cover_url ~* '^https?://'
            AND cover_url !~ '\s'
            AND length(cover_url) <= 2048
        )
    ),
    ADD COLUMN theme varchar(24) NOT NULL DEFAULT 'aurora' CHECK (theme IN
        ('aurora', 'emerald', 'violet', 'amber', 'rose', 'ocean', 'sunset', 'graphite'));

CREATE OR REPLACE FUNCTION guard_competition_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    problem_snapshot record;
    presentation_edit boolean;
BEGIN
    IF TG_OP = 'DELETE' AND current_setting('cp.contest_delete', true) = 'on' THEN
        RETURN OLD;
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.sealed_at IS NOT NULL THEN
            RAISE EXCEPTION 'Competition versions must start unsealed';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.sealed_at IS NOT NULL THEN
        -- Only the public-facing text may change, only while the official run has not started.
        presentation_edit := current_setting('cp.competition_presentation_edit', true) = 'on'
            AND (to_jsonb(NEW) - 'description_md' - 'rules_md') = (to_jsonb(OLD) - 'description_md' - 'rules_md')
            AND NOT EXISTS (
                SELECT 1 FROM contest_runs r
                WHERE r.competition_id = NEW.competition_id
                  AND r.kind = 'OFFICIAL'
                  AND (r.status <> 'PENDING' OR r.starts_at <= now())
            );
        IF presentation_edit THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'Sealed competition versions are immutable';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF NEW.sealed_at IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM competition_problems WHERE competition_version_id = NEW.id) THEN
            RAISE EXCEPTION 'Cannot seal a competition version without problems';
        END IF;
        FOR problem_snapshot IN
            SELECT pv.id, pv.sealed_at FROM problem_versions pv
            JOIN competition_problems cp ON cp.problem_version_id = pv.id
            WHERE cp.competition_version_id = NEW.id ORDER BY pv.id FOR SHARE OF pv
        LOOP
            IF problem_snapshot.sealed_at IS NULL THEN
                RAISE EXCEPTION 'Competition snapshots require sealed problem versions';
            END IF;
        END LOOP;
    END IF;
    RETURN NEW;
END;
$$;
