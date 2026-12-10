# Escale: conception documents

The conception of Escale: what to build, in what order, and how it is structured. These documents are the shared reference during development. When the code has to diverge from them, the matching document is updated in the same change.

| Path | Content | Status (9 Dec 2026) |
| --- | --- | --- |
| [backlog.md](backlog.md) | Objective statement (problem, roles, interaction model, success criteria, scope, constraints, data and regulation, decisions) and the 51 user stories with acceptance criteria, security and privacy notes, priority and dependencies | Validated |
| [architecture.md](architecture.md) | Architecture overview, the rule that Escale's own web apps are ordinary API clients, patterns and their reasons, technical choices, package layout, critical flow, story-to-class traceability, feasibility findings | Validated; feasibility complete, no blocker |
| [diagrams/class-diagram.puml](diagrams/class-diagram.puml) | UML class diagram: clients, layers, ports, adapters, patterns, trust boundaries | Validated |
| [diagrams/sequence-chat-to-ticket.puml](diagrams/sequence-chat-to-ticket.puml) | Sequence diagram of the critical flow: sign-in, chat answer, ticket from chat, reply email | Validated |
| [images/](images/) | PNG renders of both diagrams, and the architecture overview | Generated |

## Rendering the diagrams

```sh
make diagrams
# or: plantuml -tpng -DPLANTUML_LIMIT_SIZE=16384 -o ../images docs/diagrams/*.puml
```

The size limit is needed because the class diagram is larger than PlantUML's default 4096-pixel cap. The renders in `images/` were made with PlantUML 1.2020; a newer version may route a few lines differently, with the same structure and colours. Re-render and commit the PNGs whenever a `.puml` file changes.

## Rules kept from the conception

- Every route the server exposes is in `api/openapi.yaml`; CI fails on an undocumented route.
- Escale's own web apps use only `@escale/sdk`, with the same tokens, CORS rules and rate limits as any external client.
- Every decision stays open to revision during development; record the change here when it happens.

## Changes during development

| Date | Change | Documents |
| --- | --- | --- |
| 10 Dec 2026 | Foundation (development step 1). Package layout completed with `internal/config`, `internal/logging`, `internal/architecture` (a test that enforces the layer rules), `internal/testutil/pgtest` and `deploy/postgres`. Class diagram: `HealthHandler`, the request ID, access log, panic recovery, security headers and body limit middleware, and the `Migrations` runner. Feasibility: oapi-codegen v2.9.0 and kin-openapi v0.154.0 checked against the 3.1 spec; pgvector 0.8.7 pinned (1.0.0 to review with US-16); pgvector found to be an untrusted extension, so a superuser creates it at install. No story, rule or decision changed | architecture.md, class-diagram.puml, images/class-diagram.png |
| 10 Dec 2026 | The presentation package `internal/http` is renamed `internal/rest`, so its name no longer clashes with the standard library's `net/http` | architecture.md, class-diagram.puml, images/class-diagram.png |
| 10 Dec 2026 | US-02. Stored secrets: `ESCALE_MASTER_KEY` and `ESCALE_PREVIOUS_MASTER_KEYS`; the `SecretBox` adapter lives in `internal/infra/aesgcm` (the package tree said `infra/crypto`, a name that shadows the standard library like `http` did; the password hasher will follow in `infra/argon2id`); each secret sits in a `bytea` column named `*_encrypted`, which the startup re-encrypts after a key rotation (`SecretReencryption`). The `SecretBox` port keeps its two methods | architecture.md, class-diagram.puml, images/class-diagram.png |
