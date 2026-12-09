// Package http is Escale's presentation layer: the router, the middleware
// chain, the handlers of the operations generated from api/openapi.yaml, and
// the problem details (RFC 9457) answered on every error.
//
// It sits on trust boundary TB1, so everything it receives is untrusted.
// Handlers stay thin: they decode a request, call an application service and
// encode the result. They hold no business rule and never reach the database
// or another adapter directly.
//
// To add an operation, describe it in api/openapi.yaml, run `make generate`,
// then implement the generated method on the module's handler, which is
// embedded in API.
package http
