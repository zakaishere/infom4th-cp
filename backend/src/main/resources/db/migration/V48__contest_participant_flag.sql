-- Flag Arena-only or bulk-imported contest participant accounts so organizers can
-- filter, audit, and manage competition accounts separately after an event.
ALTER TABLE users ADD COLUMN contest_participant boolean NOT NULL DEFAULT false;
CREATE INDEX users_contest_participant_idx ON users (contest_participant) WHERE contest_participant = true;
