# Escale API

For host developers who build on Escale. The contract is [`api/openapi.yaml`](../api/openapi.yaml) (OpenAPI 3.1): the server code is generated from it, every request is validated against it, and CI fails when a route is missing from it. Escale's own web apps use the same public API, with no private endpoint.

## Conventions

- The versioned API lives under `/v1` as the features arrive; the health probes stay at the root.
- Errors use the [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details format (`application/problem+json`) and never carry internal details.
- A request that breaks the contract gets a 422 that lists each invalid field and the rule it breaks, without quoting the values: `{"status": 422, "errors": [{"field": "email", "reason": "must be a valid email"}]}`. Unknown parameters and body properties are refused too.
- A JSON body holds at most 1 MiB, 10,000 values and 32 levels of nesting.
- Lists are paginated with a cursor: send `limit` (1 to 100, 25 by default), then pass each answer's `next_cursor` as `cursor` until it is absent.
- Each response carries an `X-Request-ID` header, also written in the logs; quote it when reporting a problem.
- `GET /healthz` answers 200 while the process runs; `GET /readyz` answers 503 when the database is unreachable.

Authentication, the typed JavaScript SDK (`@escale/sdk`) and webhooks are described here as their stories land.
