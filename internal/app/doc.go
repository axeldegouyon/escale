// Package app is the application layer: one sub-package per module (tickets,
// assistant, identity and so on), each holding the services that carry out
// the use cases of the backlog.
//
// Services depend on the domain and on the ports it owns, received through
// their constructors; they never import net/http, a database driver or an
// infrastructure adapter. They are called by the HTTP handlers and the job
// runner, and they are unit tested with in-memory fakes of the ports. The
// test in internal/architecture enforces these rules.
package app
