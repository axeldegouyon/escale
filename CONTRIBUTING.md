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
make generate          # regenerate the server code after editing api/openapi.yaml
make build             # build bin/escale
make up                # start Escale and PostgreSQL with Docker Compose
make diagrams          # render docs/diagrams into docs/images
```

To run the binary directly, set `ESCALE_DATABASE_URL` to a PostgreSQL database prepared as described in [Using your own PostgreSQL](docs/operations.md#using-your-own-postgresql), then run `make run`.

## Project layout

```text
cmd/escale/            composition root: wires the adapters into the application
api/                   API contract (openapi.yaml): the server code is generated from it, requests are validated against it
migrations/            SQL migrations, embedded in the binary
internal/
  domain/              business rules and ports (interfaces); standard library only
  app/                 application services, one sub-package per module
  rest/                router, middleware, handlers, problem details
  infra/postgres/      PostgreSQL adapter: pool, migrations, unit of work, repositories
  config/              configuration from the environment
  logging/             structured JSON logs and request IDs
  architecture/        test that enforces the layer rules
  testutil/pgtest/     disposable PostgreSQL databases for integration tests
deploy/postgres/       database initialization for Docker Compose
docs/                  operations and API guides, objective, backlog, architecture, data model and diagrams
```
