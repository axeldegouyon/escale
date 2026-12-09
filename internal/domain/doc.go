// Package domain holds Escale's business rules: entities, value objects,
// domain events and the ports (interfaces) the rest of the application
// implements.
//
// The domain depends on nothing outside itself and the Go standard library:
// no database driver, HTTP, LLM client or framework. Infrastructure adapters
// implement its ports and the composition root (cmd/escale) wires them, so a
// database, provider or host can change without touching a rule. The test in
// internal/architecture enforces this.
package domain
