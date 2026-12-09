// Package infra groups the adapters that plug Escale's ports into outside
// systems, one sub-package per system: postgres for the database, and later
// llm, email, files, host and crypto.
//
// An adapter implements a port declared in internal/domain, isolates the
// third-party library it wraps, and never imports the application or HTTP
// layers. Only the composition root (cmd/escale) chooses and builds adapters.
// The test in internal/architecture enforces these rules.
package infra
