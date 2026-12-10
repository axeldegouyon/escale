# Escale

**A self-hosted, AI-first support engine.** Escale answers most customer questions instantly through an AI assistant grounded in your knowledge base, turns real problems into tracked tickets, and publishes incident and news announcements, for one application per installation.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Go version](https://img.shields.io/github/go-mod/go-version/axeldegouyon/escale)](go.mod)

> [!IMPORTANT]
> Escale is in early development and not ready for production. The platform foundation is in place: one binary, configuration, structured logging, health probes, database migrations, the API contract and the container setup. The features below are being built story by story, in the order of the [backlog](docs/backlog.md).

## Why Escale

A small SaaS team needs support that answers most questions at once and handles real problems reliably, without running a heavy helpdesk or paying per agent. Open-source helpdesks are either heavy to run or keep key features (SLAs, audit logs, AI) in paid editions. Escale combines AI-first answering, tickets, announcements and a headless integration kit under the MIT licence, and runs as one container next to PostgreSQL.

## Features

Planned for version 1:

- **Assistant chat**: instant, streamed answers from the knowledge base and the host's read-only tools, with sources, clearly labelled as AI. It says so when it cannot answer reliably.
- **Tickets**: opened by the customer, or proposed by the assistant when it detects an important problem; list, conversation, attachments, close and reopen.
- **Email**: reply notifications grouped per ticket, agent alerts, reply by email.
- **Agent and admin side**: inbox, ticket view with the chat transcript and what the AI tried, knowledge base, announcements, settings, SLA alerts, audit log, reports.
- **Announcements**: incidents and news on a public page and as a banner.
- **Bring your own LLM**: any OpenAI-compatible endpoint (OpenAI, DeepInfra, Sail Research, a local server) or Anthropic, chosen per task, with an optional fallback provider and a budget cap.
- **Headless by design**: a REST API described by OpenAPI, a typed JavaScript SDK and signed webhooks. Escale's own web apps use the public API only, with no private endpoint.
- **Privacy built in**: minimal personal data, encryption of secrets and files, GDPR export and erasure, retention jobs.
- **Localized and themeable**: French and English, light and dark modes, your brand's logo and colours.

Out of scope for version 1: phone and SMS, social channels, a hosted multi-tenant edition, and AI that performs actions (host tools stay read-only).

## Quick start

Requirements: Docker with Compose v2, on a server with at least 1 vCPU and 1 GB of RAM.

```sh
git clone https://github.com/axeldegouyon/escale.git
cd escale
cp .env.example .env
# In .env, set POSTGRES_PASSWORD and ESCALE_DB_PASSWORD (for example: openssl rand -hex 24)
# and ESCALE_MASTER_KEY (openssl rand -hex 32), then back up the master key.
docker compose up -d --build --wait
curl http://127.0.0.1:8080/readyz
```

Docker Compose starts PostgreSQL (with pgvector) and Escale, applies the database migrations, then serves on `127.0.0.1:8080`. Before opening Escale to the Internet, put a reverse proxy that terminates TLS in front of it.

Stop the stack with `docker compose down`; the data stays in the `postgres-data` volume.

## Configuration

Escale reads its configuration from environment variables and checks all of them at startup: a missing or invalid variable stops it with a message that names the variable.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `ESCALE_DATABASE_URL` | Yes | | PostgreSQL connection URL, such as `postgres://escale:PASSWORD@db:5432/escale`. It is never written to the logs. |
| `ESCALE_MASTER_KEY` | Yes | | Key that encrypts the secrets Escale stores: 64 hexadecimal characters, generated with `openssl rand -hex 32`. See [Master key](#master-key). |
| `ESCALE_PREVIOUS_MASTER_KEYS` | No | | Only while replacing the master key: the keys it replaced, comma-separated. |
| `ESCALE_HTTP_ADDR` | No | `:8080` | Address the HTTP server listens on. |
| `ESCALE_LOG_LEVEL` | No | `info` | Minimum log level: `debug`, `info`, `warn` or `error`. |

With Docker Compose, set the variables of [`.env.example`](.env.example) in `.env` instead; Compose builds `ESCALE_DATABASE_URL` from them.

### Master key

Escale encrypts every secret it stores, such as LLM provider keys and mail server passwords, with AES-256-GCM, under a key derived from `ESCALE_MASTER_KEY`. The database only holds ciphertext, so a copy of the database does not reveal the secrets.

- **Back up the master key apart from the database backups.** Without it, the stored secrets cannot be read and must be entered again; stored next to a backup, it would unlock it.
- **Keep it out of version control**, like the passwords. Escale never writes it to the logs.

To replace the master key, for example when someone who knew it leaves:

1. Generate a new key with `openssl rand -hex 32`.
2. Set the new key as `ESCALE_MASTER_KEY`, and the old one as `ESCALE_PREVIOUS_MASTER_KEYS`.
3. Restart Escale. Before it serves traffic, it re-encrypts every stored secret with the new key, then logs that the previous keys can be removed. With several instances, stop them all before starting them with the new configuration: an instance still on the old key alone cannot read what the new key encrypted.
4. Remove `ESCALE_PREVIOUS_MASTER_KEYS` and restart.
5. Keep the old key as long as the database backups made before the change: restoring one needs it back in `ESCALE_PREVIOUS_MASTER_KEYS`.

Replacing the key does not change the secrets themselves. If the old key may have leaked together with a copy of the database, also replace the secrets at their source, such as the LLM provider keys.

If Escale finds a stored secret encrypted with a key it does not have, it refuses to start and names the variable to set, instead of running with secrets it cannot read.

### Using your own PostgreSQL

Escale needs PostgreSQL 16 or later with the [pgvector](https://github.com/pgvector/pgvector) extension. Escale's role needs no superuser rights, but pgvector is not a trusted extension, so a superuser creates it once:

```sql
CREATE ROLE escale LOGIN PASSWORD 'change-me';
CREATE DATABASE escale OWNER escale;
\connect escale
CREATE EXTENSION vector;
```

Escale then creates and upgrades its own tables at startup. When several instances start together, one applies the migrations while the others wait.

## API

The API contract is [`api/openapi.yaml`](api/openapi.yaml) (OpenAPI 3.1). The server code is generated from it, and CI fails when a route is missing from it.

- The versioned API will live under `/v1` as the features arrive; the health probes stay at the root.
- Errors use the [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details format (`application/problem+json`) and never carry internal details.
- Each response carries an `X-Request-ID` header, also written in the logs.
- `GET /healthz` answers 200 while the process runs; `GET /readyz` answers 503 when the database is unreachable.

## Development

### Prerequisites

- [Go](https://go.dev/dl/) 1.27 or later
- [Docker](https://docs.docker.com/get-docker/), for the integration tests and the container
- [golangci-lint](https://golangci-lint.run/) v2.16
- Make, and optionally [PlantUML](https://plantuml.com/) to render the diagrams

### Common tasks

```sh
make help              # list the tasks
make test              # unit tests
make test-integration  # unit and integration tests, against PostgreSQL in Docker
make lint              # linters and format checks
make vuln              # known vulnerabilities in the code and its dependencies
make generate          # regenerate the server code after editing api/openapi.yaml
make build             # build bin/escale
make up                # start Escale and PostgreSQL with Docker Compose
```

To run the binary directly, set `ESCALE_DATABASE_URL` to a PostgreSQL database prepared as described in [Using your own PostgreSQL](#using-your-own-postgresql), then run `make run`.

### Project layout

```text
cmd/escale/            composition root: wires the adapters into the application
api/openapi.yaml       API contract; the server code is generated from it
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
docs/                  objective, backlog, architecture and diagrams
```

## Contributing

Contributions are welcome. Before opening a pull request:

1. Read the [design documents](docs/README.md) and check that the change fits a story of the backlog; propose new needs as an issue first.
2. Follow the conventions above, and add tests for the change.
3. Run `make lint test-integration vuln` and make sure everything passes.

## Security

Please do not report security vulnerabilities in public issues. Report them privately through GitHub's [private vulnerability reporting](https://github.com/axeldegouyon/escale/security/advisories/new).

## License

Escale is released under the [MIT License](LICENSE).
