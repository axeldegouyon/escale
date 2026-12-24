-- A one-time code works once: the step of the last one that was accepted is kept.
ALTER TABLE staff_users ADD COLUMN totp_last_step integer;

-- The retention looks for merged tickets too, which are closed without having been solved.
DROP INDEX tickets_solved_at;
CREATE INDEX tickets_over_at ON tickets ((coalesce(solved_at, closed_at)));
