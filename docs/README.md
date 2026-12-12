# Escale documentation

## Guides

| Path | Content |
| --- | --- |
| [operations.md](operations.md) | Running Escale: installation with Docker Compose, configuration, master key and its rotation, metrics, health probes, using your own PostgreSQL |
| [api.md](api.md) | The REST API's conventions: errors, validation, limits, pagination, request IDs |

Developers start with [CONTRIBUTING.md](../CONTRIBUTING.md) at the root of the repository.

## Conception

What to build, in what order, and how it is structured. These documents are the shared reference during development. When the code has to diverge from them, the matching document is updated in the same change.

| Path | Content | Status |
| --- | --- | --- |
| [backlog.md](backlog.md) | Objective statement (problem, roles, interaction model, success criteria, scope, constraints, data and regulation, decisions) and the 51 user stories with acceptance criteria, security and privacy notes, priority and dependencies | Validated |
| [architecture.md](architecture.md) | Architecture overview, the rule that Escale's own web apps are ordinary API clients, patterns and their reasons, technical choices, package layout, critical flow, story-to-class traceability, feasibility findings | Validated; feasibility complete, no blocker |
| [database.md](database.md) | Data model: how the migrations build the database story by story, conventions and their reasons, tables by module, where personal data lives and when it is deleted, decisions | Validated (11 Dec 2026) |
| [diagrams/ldm.puml](diagrams/ldm.puml) | Logical data model: entities, attributes, keys and relationships, grouped by module | Validated (11 Dec 2026) |
| [diagrams/class-diagram.puml](diagrams/class-diagram.puml) | UML class diagram: clients, layers, ports, adapters, patterns, trust boundaries | Validated |
| [diagrams/sequence-chat-to-ticket.puml](diagrams/sequence-chat-to-ticket.puml) | Sequence diagram of the critical flow: sign-in, chat answer, ticket from chat, reply email | Validated |
| [images/](images/) | PNG renders of the diagrams, and the architecture overview | Generated |

## Rendering the diagrams

```sh
make diagrams
# or: plantuml -tpng -DPLANTUML_LIMIT_SIZE=16384 -o ../images docs/diagrams/*.puml
```

The size limit is needed because the class diagram is larger than PlantUML's default 4096-pixel cap. The renders in `images/` were made with PlantUML 1.2020; a newer version may route a few lines differently, with the same structure and colours. Re-render and commit the PNGs whenever a `.puml` file changes.

## Rules kept from the conception

- Every route the server exposes is in `api/openapi.yaml`; CI fails on an undocumented route. The one exception, decided on 10 Dec 2026, is `GET /metrics`: it is served for operators on a listener of its own (`ESCALE_METRICS_ADDR`, off by default), never on the public port.
- Every request input in `api/openapi.yaml` is bounded, and the server validates every request against it: a string has a `maxLength` or an `enum`, a number a `minimum` and `maximum`, an array `maxItems`, an object `additionalProperties: false`, a format is one the server checks, and a body is JSON. Operations live under `/v1`, except the probes. CI fails on a break (US-05).
- Escale's own web apps use only `@escale/sdk`, with the same tokens, CORS rules and rate limits as any external client.
- Every operation in `api/openapi.yaml` states its `security`, `[]` for a public one; the server refuses to start otherwise (US-08).
- `IdentityService` was split during US-08, on 12 Dec 2026: `AuthService` signs staff in and authenticates their requests, `StaffService` manages their accounts, and `StaffHandler` serves the account management.
- Every decision stays open to revision during development; record the change here when it happens.
