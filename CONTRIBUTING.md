# Contributing to Escale

Contributions are welcome. Before opening a pull request:

1. Read the [design documents](docs/README.md) and check that the change fits a story of the [backlog](docs/references/backlog.md); propose new needs as an issue first.
2. Follow the conventions of the code around the change, and add tests for it.
3. Run the checks described below and make sure everything passes.

Please report security vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Prerequisites

- [Node.js](https://nodejs.org/) 26 LTS, pinned in `.node-version`. The server runs its `.ts` files directly with Node's built-in type stripping, so there is no build step.
- [pnpm](https://pnpm.io/) 12, pinned in `packageManager`
- [Docker](https://docs.docker.com/get-docker/) with Compose v2, for the integration tests, PostgreSQL and the container image
- Optionally [PlantUML](https://plantuml.com/) to render the diagrams

## Common tasks

```sh
pnpm install --frozen-lockfile  # install the exact versions from the lockfile
pnpm test                       # unit tests with node:test
pnpm test:integration           # unit and integration tests against PostgreSQL in Docker
pnpm test:e2e                   # Playwright end-to-end tests for the web apps
pnpm lint                       # linters and format checks
pnpm exec tsc --noEmit          # type check (strict, erasableSyntaxOnly)
pnpm audit --prod               # fail on high and critical vulnerabilities
pnpm start                      # run the server directly
pnpm diagrams                   # render docs/diagrams into docs/images
```

To run the server directly, set `ESCALE_DATABASE_URL` to a PostgreSQL database prepared as described in [Using your own PostgreSQL](docs/guides/operations.md#using-your-own-postgresql) and `ESCALE_MASTER_KEY`, then run `pnpm start`.

## Code conventions

- **TypeScript only.** The code uses erasable syntax so Node can run it without a transpiler: no `enum`, `namespace` or parameter properties, and relative imports name the `.ts` file. `verbatimModuleSyntax` requires explicit `import type` for type-only imports.
- **Layering is enforced by a test.** `server/src/domain/` holds business rules and ports and imports nothing from `app/`, `rest/` or `infra/`, and no npm package. `server/src/app/` imports no adapter. Only `server/src/infra/` and `server/src/rest/` import the third-party packages they wrap.
- **The API contract comes first.** Operations are declared in `api/openapi.yaml`; routes and request validation are built from it, and a test fails when an operation has no handler or a route is not in the contract. Requests are allow-list validated, and errors use RFC 9457 problem details.
- **Formatting and linting.** Prettier formats the code; generated files and outputs are listed in `.prettierignore`.

## Dependencies and the npm supply chain

Escale keeps its dependency list short and controls what gets installed (see [Dependencies and the npm supply chain](docs/references/architecture.md#dependencies-and-the-npm-supply-chain)). A new dependency is a reviewed change: explain in the pull request why it is needed, and check the maintainers, age, weekly downloads, its own dependencies, install scripts, provenance, and whether 50 lines of our own code would do instead. Runtime dependencies stay under 15 direct packages, and `@escale/sdk` has none.

Do not weaken the settings in `pnpm-workspace.yaml`: no dependency runs install scripts (`strictDepBuilds`, `allowBuilds`), versions must be at least 7 days old (`minimumReleaseAge`), trust downgrades are refused (`trustPolicy: no-downgrade`), and exotic sources are blocked (`blockExoticSubdeps`). Install with `--frozen-lockfile`; a change to `pnpm-lock.yaml` is reviewed like code. An urgent security fix bypasses the release-age delay only by name and exact version in `minimumReleaseAgeExclude`, with a comment and an issue to remove the entry.

## Database queries and background jobs

- **The schema** is one migration, `server/migrations/0001_schema.sql`, until the first release: a story adds its tables there, following [database.md](docs/references/database.md). Escale records the migration as applied, so after the file changes, recreate your development database (`docker compose down -v`, then start it again).
- **Queries** use Kysely, the typed SQL query builder, behind repository implementations in `server/src/infra/postgres/`. Table types are generated from the migrated database by `kysely-codegen` into `server/src/infra/postgres/db.d.ts`, and CI fails when the committed types differ. Vector queries use Kysely's `sql` template with a typed result.
- **A background job** is a kind, such as `email.ticket_replied`, and a handler registered in `server/src/app/jobs/`. Services add jobs through the domain's queue port, in their transaction, so the outbox keeps the job with the change that caused it. The payload holds IDs only, never personal data. A job runs at least once, so the handler must be idempotent, and its errors are stored and logged, so they must not quote personal data.

## Project layout

```text
package.json            workspace root: scripts only, no runtime dependencies
pnpm-workspace.yaml     workspace packages and supply-chain settings
api/                    API contract (openapi.yaml): handlers and validation follow it
server/                 @escale/server (private): runs directly from its .ts files
  src/main.ts           composition root: wires adapters from configuration
  src/cli.ts            operator commands (setup-link)
  src/domain/           entities, value objects, ports (interfaces)
  src/app/              application services, one folder per module
    jobs/               job runner and handlers by kind
  src/rest/             router built from the contract, middleware, handlers, SSE
  src/infra/postgres/   repositories, job queue and outbox, search, notify; db.d.ts holds generated types
  src/infra/llm/        OpenAI-compatible and Anthropic-compatible adapters, decorators
  src/infra/crypto/     SecretBox, PasswordHasher, AccessTokens
  src/infra/clock/      system clock
  src/infra/email/      SMTP sender and IMAP reader
  src/infra/files/      local, S3 and encrypting file storage
  src/infra/host/       host app gateway
  src/config/           configuration from the environment, validated at boot
  src/logging/          structured JSON logs and request IDs
  migrations/           SQL migrations, shipped in the image and applied at startup
  test/                 node:test suites, architecture test, database and clock helpers
web/
  sdk/                  @escale/sdk (generated types and helpers; no runtime dependencies; published to npm)
  customer/  admin/     Preact apps on @escale/sdk only, served as static files
deploy/postgres/        database initialization for Docker Compose
docs/                   guides, references, diagrams and their renders
```
