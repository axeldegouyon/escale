-- name: InsertOneTimeToken :exec
INSERT INTO one_time_tokens (id, purpose, token_hash, staff_id, expires_at, created_at)
VALUES (@id, @purpose, @token_hash, @staff_id, @expires_at, @now);

-- name: OneTimeTokenByHash :one
-- Locks the link until the transaction ends, so a link is used once.
SELECT id, purpose, token_hash, staff_id, expires_at, used_at, created_at
FROM one_time_tokens
WHERE token_hash = @token_hash
FOR UPDATE;

-- name: MarkOneTimeTokenUsed :exec
UPDATE one_time_tokens
SET used_at = @now::timestamptz
WHERE id = @id;

-- name: DeleteUnusedTokensByPurpose :exec
DELETE FROM one_time_tokens
WHERE purpose = @purpose AND used_at IS NULL;

-- name: DeleteUnusedStaffTokens :exec
DELETE FROM one_time_tokens
WHERE staff_id = @staff_id AND used_at IS NULL;
