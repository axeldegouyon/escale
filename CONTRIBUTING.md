# Contributing to Escale

Contributions are welcome. Before opening a pull request:

1. Read the [design documents](docs/README.md) and check that the change fits a story of the [backlog](docs/backlog.md); propose new needs as an issue first.
2. Follow the conventions of the code around the change, and add tests for it.
3. Run `make lint test-integration vuln` and make sure everything passes.

Please report security vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Prerequisites

- [Go](https://go.dev/dl/) 1.27 or later
- [Docker](https://docs.docker.com/get-docker/), for the integration tests and the container
- [golangci-lint](https://golangci-lint.run/) v2.16
- Make, and optionally [PlantUML](https://plantuml.com/) to render the diagrams

## Common tasks

```sh
make help              # list the tasks
make test              # unit tests
make test-integration  # unit and integration tests, against PostgreSQL in Docker
make lint              # linters and format checks
make vuln              # known vulnerabilities in the code and its dependencies
make generate          # regenerate the server code (api/openapi.yaml) and the typed SQL (sqlc)
make build             # build bin/escale
make up                # start Escale and PostgreSQL with Docker Compose
make diagrams          # render docs/diagrams into docs/images
```

To run the binary directly, set `ESCALE_DATABASE_URL` to a PostgreSQL database prepared as described in [Using your own PostgreSQL](docs/operations.md#using-your-own-postgresql), then run `make run`.

## Database queries and background jobs

- **The schema** is one migration, `migrations/0001_schema.sql`, until the first release: a story adds its tables there, following [database.md](docs/database.md). Escale records the migration as applied, so after the file changes, recreate your development database (`docker compose down -v`, then `make up`).
- **Queries** are written in SQL in `internal/infra/postgres/queries/*.sql`; `make generate` turns them into typed Go code with sqlc, checked against the schema the migrations build. Repositories call that code through `Conn(ctx, pool)`, so they join the caller's transaction.
- **A background job** is a kind, such as `email.ticket_replied`, and a handler registered for it in `jobHandlers` in `cmd/escale/main.go`. Services add jobs through the `domain.JobQueue` port, in their transaction. The payload holds IDs only, never personal data. A job runs at least once, so the handler must be idempotent, and its errors are stored and logged, so they must not quote personal data.

## Project layout

```text
cmd/escale/            composition root: wires the adapters into the application
api/                   API contract (openapi.yaml): the server code is generated from it, requests are validated against it
migrations/            SQL migrations, embedded in the binary
internal/
  domain/              business rules and ports (interfaces); standard library only
  app/                 application services, one sub-package per module; jobs/ runs the background jobs
  rest/                router, middleware, handlers, problem details
  infra/postgres/      PostgreSQL adapter: pool, migrations, unit of work, job queue, repositories
    queries/           SQL queries (*.sql) and the Go code sqlc generates from them
  infra/clock/         the system clock
  config/              configuration from the environment
  logging/             structured JSON logs and request IDs
  architecture/        test that enforces the layer rules
  testutil/            disposable PostgreSQL databases (pgtest) and a clock tests move (fakeclock)
deploy/postgres/       database initialization for Docker Compose
docs/                  operations and API guides, objective, backlog, architecture, data model and diagrams
```
