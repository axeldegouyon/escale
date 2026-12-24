# Developing Escale

You need Node.js (the version of `.node-version`), npm, and Docker for the databases and the scanners.

## Run from the sources

```sh
npm ci
npm run build:sdk
cp .env.example .env    # Fill the values, and ESCALE_DATABASE_URL
npm run dev --workspace @escale/server
npm run cli --workspace @escale/server setup-link
```

Node.js runs the TypeScript files as they are, so the server has no build step. Imports end in `.ts`, and only the syntax that Node.js can strip is allowed.

The Web template is in [its own repository](https://github.com/axeldegouyon/escale-web-template).

## Checks

The pipeline runs the same commands.

| Command | What it does |
|---|---|
| `npm run lint` | Format, code rules, types, and generated files up to date |
| `npm test` | Every test |
| `npm run test:coverage` | Tests of the server, with their coverage |
| `npm run test:load` | Load on three instances: fails above 0.1% of errors |
| `npm run audit` | Known vulnerabilities, and the supply-chain settings |
| `npm run build` | The SDK and the image of the Core |
| `npm run scan:code` | Static analysis (Semgrep) |
| `npm run scan:pipeline` | Workflows (actionlint) and Dockerfiles (hadolint) |
| `npm run scan:image` | Vulnerabilities of the image (Trivy), after a build |
| `npm run docs` | Site of the documentation in `site/`; a broken link fails |

The tests need PostgreSQL with pgvector. They create a database each, and delete it:

```sh
docker run -d --name escale-test -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55440:5432 pgvector/pgvector:pg17
```

`ESCALE_TEST_DATABASE_URL` points them at another server.

## Change the API

1. Edit `api/openapi.yaml`. The router, the validation of the requests and the access rules come from it.
2. Run `npm run generate`: it writes the types of the server and of the SDK.
3. Write the handler. The types fail until every operation has one, and the tests check each answer against the contract.

Changes to `/v1` only add: clients of an older version must keep working.

## Change the database

1. Add a numbered file to `core/server/migrations/`. Never edit one that was released.
2. Run `npm run generate:db`, which applies the migrations to an empty database and writes the types of its tables.
3. Update the [data model](../references/Database.md) and its diagram.

A column that holds a secret ends in `_encrypted`, and its context is `<table>.<column>:<id>`: this is how a new master key finds it.

## Where things go

The [architecture](../references/Architecture.md) describes the layers. A test fails when an import breaks them: the domain imports nothing, the application only knows the domain, and `composition.ts` alone knows the adapters.

Whatever the agent can do goes through `ToolGateway`. Add no other way.

### Add an adapter

To connect another email service, storage or model API:

1. Write a class in `core/server/src/infra/` that implements the interface of `core/server/src/domain/ports/`: `EmailSender`, `FileStorage`, `LLMProvider`, `MalwareScanner`, `CaptchaVerifier`.
2. Add it to the factory next to it (`create-email-sender.ts`, `create-file-storage.ts`, `create-llm-provider.ts`), or to `composition.ts`. Nothing else knows the class.
3. Add its variables to the schema of `core/server/src/config/config.ts`, to `.env.example` and to `compose.yaml`. A test compares the three.

A value that may differ between two installations is a variable, never a constant.

## Release

Escale and its Web template have separate versions.

1. Set the version in the `package.json` files.
2. Push a tag such as `v1.2.0`. The release workflow publishes the image on GitHub Packages and the SDK on npm, both with their provenance.

It needs three settings, once: an environment named `release` (add reviewers to approve each release), npm trusted publishing for `@escale/sdk` with the workflow `release.yml`, and "GitHub Actions" as the source of GitHub Pages.
