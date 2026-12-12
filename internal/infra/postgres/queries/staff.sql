-- name: InsertStaff :exec
INSERT INTO staff_users (id, email, name, role, language, password_hash, active, failed_logins, created_at, updated_at)
VALUES (@id, @email, @name, @role, @language, sqlc.narg(password_hash), @active, 0, @now, @now);

-- name: StaffByID :one
SELECT id, email, name, role, language, password_hash, active, failed_logins,
       locked_until, password_changed_at, last_login_at, created_at, updated_at
FROM staff_users
WHERE id = @id;

-- name: StaffByIDForUpdate :one
-- Locks the account until the transaction ends, so that changes made to it
-- at the same time apply one after the other. NO KEY UPDATE leaves the key
-- share locks of new sessions free, so a refresh never waits for it.
SELECT id, email, name, role, language, password_hash, active, failed_logins,
       locked_until, password_changed_at, last_login_at, created_at, updated_at
FROM staff_users
WHERE id = @id
FOR NO KEY UPDATE;

-- name: StaffByEmail :one
SELECT id, email, name, role, language, password_hash, active, failed_logins,
       locked_until, password_changed_at, last_login_at, created_at, updated_at
FROM staff_users
WHERE email = @email;

-- name: ListStaff :many
-- A page of the accounts, oldest first: IDs are UUIDv7, ordered by time.
SELECT id, email, name, role, language, password_hash, active, failed_logins,
       locked_until, password_changed_at, last_login_at, created_at, updated_at
FROM staff_users
WHERE id > @after
ORDER BY id
LIMIT @row_limit;

-- name: UpdateStaff :execrows
UPDATE staff_users
SET name = @name, role = @role, language = @language, active = @active, updated_at = @now
WHERE id = @id;

-- name: SetStaffPassword :execrows
UPDATE staff_users
SET password_hash = @password_hash::text, password_changed_at = @now::timestamptz, failed_logins = 0, locked_until = NULL, updated_at = @now
WHERE id = @id;

-- name: CountLoginAttempt :execrows
-- Counts an attempt only while the count is still the one the caller read
-- and no wait runs, so attempts sent together count one by one.
UPDATE staff_users
SET failed_logins = @failures, locked_until = sqlc.narg(locked_until), updated_at = @now
WHERE id = @id AND failed_logins = @expected AND (locked_until IS NULL OR locked_until <= @now);

-- name: RecordLogin :exec
UPDATE staff_users
SET failed_logins = 0, locked_until = NULL, last_login_at = @now::timestamptz, updated_at = @now
WHERE id = @id;

-- name: CountLoginAdmins :one
-- Locks the counted accounts until the transaction ends, so two changes made
-- together cannot each remove a different last administrator. They are
-- locked in ID order, the same for every transaction, so two of them never
-- wait for each other.
SELECT count(*) FROM (
    SELECT id FROM staff_users
    WHERE role = 'admin' AND active AND password_hash IS NOT NULL
    ORDER BY id
    FOR NO KEY UPDATE
) AS admins;
