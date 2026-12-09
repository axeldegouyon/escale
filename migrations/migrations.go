// Package migrations embeds the SQL migrations that Escale applies at
// startup, before it serves traffic.
//
// Rules for a new migration:
//   - Name it <version>_<description>.sql with the next zero-padded version,
//     such as 0002_job_queue.sql.
//   - Never edit a migration once it is merged: add a new one instead.
//   - Leave out transaction control (BEGIN, COMMIT) and statements that cannot
//     run in a transaction, such as CREATE INDEX CONCURRENTLY: all pending
//     migrations run in one transaction.
//   - Keep each change compatible with the previous release while instances
//     are upgraded one by one: add first, remove in a later release.
package migrations

import "embed"

// FS holds every migration file, at its root.
//
//go:embed *.sql
var FS embed.FS
