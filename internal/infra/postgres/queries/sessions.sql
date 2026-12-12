-- name: InsertSession :exec
INSERT INTO sessions (id, staff_id, refresh_token_hash, family_id, signed_in_at, expires_at, created_at)
VALUES (@id, @staff_id, @refresh_token_hash, @family_id, @signed_in_at, @expires_at, @now);

-- name: SessionByRefreshTokenHash :one
-- Locks the session until the transaction ends, so a token is refreshed once.
SELECT id, staff_id, refresh_token_hash, family_id, signed_in_at, expires_at, replaced_at, revoked_at, created_at
FROM sessions
WHERE refresh_token_hash = @refresh_token_hash
FOR UPDATE;

-- name: ReplaceSession :exec
-- Records that a refresh replaced the token. A session already revoked or
-- replaced keeps its first dates.
UPDATE sessions
SET revoked_at = coalesce(revoked_at, @now::timestamptz), replaced_at = coalesce(replaced_at, @now::timestamptz)
WHERE id = @id;

-- name: RevokeSessionFamily :exec
UPDATE sessions
SET revoked_at = @now::timestamptz
WHERE family_id = @family_id AND revoked_at IS NULL;

-- name: RevokeStaffSessions :exec
UPDATE sessions
SET revoked_at = @now::timestamptz
WHERE staff_id = @staff_id AND revoked_at IS NULL;

-- name: DeleteExpiredStaffSessions :exec
-- Tidying never waits: rows another transaction holds, such as a sign-out
-- revoking them, are left for the next sign-in or refresh.
DELETE FROM sessions
WHERE id IN (
    SELECT expired.id FROM sessions AS expired
    WHERE expired.staff_id = @staff_id AND expired.expires_at < @now
    FOR UPDATE SKIP LOCKED
);

-- name: LiveStaffRole :one
-- The current role of an active staff member whose sign-in is live: the
-- check every authenticated staff request makes.
SELECT staff_users.role
FROM staff_users
WHERE staff_users.id = @staff_id
  AND staff_users.active
  AND EXISTS (
      SELECT 1 FROM sessions
      WHERE sessions.family_id = @family_id
        AND sessions.staff_id = staff_users.id
        AND sessions.revoked_at IS NULL
        AND sessions.expires_at > @now
  );
