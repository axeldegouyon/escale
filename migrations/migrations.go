// Package migrations embeds the SQL migrations that Escale applies at
// startup, before it serves traffic.
//
// Until the first release, the schema is one migration, 0001_schema.sql, that
// each story edits in place. The runner records it as applied, so after it
// changes a development database is recreated, not upgraded: with Docker
// Compose, docker compose down -v. Tests use a new database each run.
//
// From the first release on, released databases must upgrade, so:
//   - Name each new migration <version>_<description>.sql with the next
//     zero-padded version, such as 0002_ticket_tags.sql.
//   - Never edit a released migration: add a new one instead.
//   - Leave out transaction control (BEGIN, COMMIT) and statements that cannot
//     run in a transaction, such as CREATE INDEX CONCURRENTLY: all pending
//     migrations run in one transaction.
//   - Keep each change compatible with the previous release while instances
//     are upgraded one by one: add first, remove in a later release.
//   - Store each secret, sealed by the SecretBox, in a bytea column of its
//     own whose name ends with _encrypted, such as api_key_encrypted: after
//     a master key rotation, Escale finds the columns to re-encrypt by that
//     name alone. Never put a secret in a text or JSON column.
package migrations

import "embed"

// FS holds every migration file, at its root.
//
//go:embed *.sql
var FS embed.FS
