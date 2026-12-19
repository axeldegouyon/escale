# Escale: architecture and feasibility

## Architecture

**Status: validated by the maintainer on 8 Dec 2026; open to revision during development.** Escale is a modular monolith built on a hexagonal (ports and adapters) architecture: one TypeScript server on Node.js, in one container image, whose business rules know nothing about PostgreSQL, SMTP, LLM providers or the host. Each of those sits behind an interface owned by the domain, so a provider, a storage or a database adapter can change without touching the rules. The instances are stateless, so scaling from 1 to 1M+ requests a month means adding instances.

**Escale's own web apps get no privileges.** The customer and admin apps are static files built only on `@escale/sdk`, exactly like the pages of a headless host app: same `/v1` endpoints, same bearer tokens, same CORS allow-list, same rate limits. The server serves their built files and nothing else; there is no private endpoint, no session cookie and no server-side rendering. CI enforces this twice: every route must appear in the OpenAPI spec, and the apps' end-to-end tests run from a separate origin.

### At a glance

![Architecture at a glance: layers, ports, adapters and trust boundaries](../images/architecture.png)

Requests cross TB1 or TB2 into the HTTP layer, application services apply the use cases, and the domain owns the rules and the ports. Adapters plug each port into its outside system; arrows point inward, so no rule depends on PostgreSQL, a provider or the host app.

### Patterns

Each pattern earns its place by solving a problem in the backlog and passing the abstraction test (a second implementation exists or is planned, a test needs a substitute, an external system is isolated, or a security boundary is enforced).

| Pattern | Where | Why | Abstraction test |
| --- | --- | --- | --- |
| Hexagonal (ports and adapters) | Whole server | Business rules stay independent of PostgreSQL, SMTP, LLMs, files and the host | Isolates every external system |
| Modular monolith | `server/src/app` modules | One process to self-host; clear module borders allow extraction later if one part must scale alone | Architectural choice |
| Repository | Domain ports, `Pg*` adapters | Persistence stays out of the domain; tests use in-memory fakes | Isolates the database; test substitute |
| Unit of Work | UnitOfWork port, PgUnitOfWork | One transaction spans the ticket, the chat link and the outbox jobs, so a ticket and its notifications are saved together or not at all | Isolates the database; needed for atomic writes across repositories |
| Strategy | `LLMProvider`, `ModelRouter` | Provider and model chosen per task at run time (US-13) | Two adapters in the backlog (OpenAI-compatible, Anthropic-compatible) |
| Adapter | LLM, SMTP, S3, host gateway | Third-party APIs behind Escale's own interfaces | Isolates external systems |
| Decorator | `FallbackProvider`, `RedactingProvider`, MeteringProvider, `EncryptingFileStorage` | Fallback, personal-data redaction, usage metering with a budget cap, and file encryption added without changing adapters | Security boundary; US-14 |
| Facade | `AssistantService` | One entry point over search, models, guards and tools; handlers stay thin | Complex subsystem behind one call |
| Chain of Responsibility | HTTP middleware, `GuardPipeline` | Ordered checks, each able to stop a request or an answer | Security boundary; several guards |
| State | `TicketStatus` | Allowed transitions and reopen window in one place (US-23) | Behaviour depends on state |
| Observer + Transactional Outbox | `EventPublisher`, `NotificationService`, `WebhookService` | Ticket events trigger emails, webhooks and live updates; written in the same transaction as the ticket, so none is lost | Several reactors per event |
| Command | `Job`, `JobHandler`, `JobRunner` | Queued, retried background work (emails, embeddings, webhooks, retention) | Several job types |
| Dependency Injection | `server/src/main.ts` composition root (constructor injection, no container library) | Concrete adapters chosen from configuration in one place | Enables test substitutes |

**Left out on purpose:** no ORM (typed SQL instead), no message broker (a PostgreSQL queue handles 1M requests a month), no event sourcing, no microservices. Each can be added later if measurements demand it.

### Technical choices

**Stack decided on 18 Dec 2026: TypeScript on Node.js, for the server as well as the SDK and the web apps.** It replaces the Go server decided on 8 Dec 2026. At 1M requests a month (about 0.4 requests a second on average) Node.js has ample headroom, and one language shares the API types between the server, `@escale/sdk` and the apps and halves the toolchain to maintain. The price is npm's supply-chain risk, managed by the rules in [Dependencies and the npm supply chain](#dependencies-and-the-npm-supply-chain). The Go code already written is ported story by story; the OpenAPI contract, the SQL migration and the test scenarios carry over unchanged.

Few dependencies, each well maintained and checked against that section before it is added.

| Concern | Choice | Reason |
| --- | --- | --- |
| Runtime and language | Node.js 26 LTS (supported until April 2029), pinned in `.node-version` and the image; TypeScript 6.0 in `strict` mode with `erasableSyntaxOnly` and `verbatimModuleSyntax`. The server runs its `.ts` files directly with Node's built-in type stripping, so it has no build step; CI runs `tsc --noEmit`. TypeScript 7 (the native compiler) follows once the code generators support it | One language end to end; no transpiler or bundler between the code and what runs on the server |
| HTTP server | Hono on `@hono/node-server`, neither with dependencies of its own; web-standard `Request` and `Response`; SSE through Hono's streaming helper | A small router with no dependency tree, rather than a framework of 15 or more packages |
| API contract | OpenAPI 3.1 written first, in `api/openapi.yaml`; `openapi-typescript` generates the types of the server handlers and of `@escale/sdk` from it; the router is built from the contract's operations, and a test fails when an operation has no handler or a route is not in the contract; every request is validated before its handler runs, parameters and JSON bodies with Ajv's JSON Schema 2020-12 engine, compiled once per operation from the same file | One source of truth for server, SDK, validation and docs |
| Request validation | Allow-list on every input: parameters, body fields and query parameter names; a test refuses a contract whose request field has no bound (length, range, item count, closed object) or an unchecked format; failures answer 422 with the invalid fields, never the values; a JSON body holds at most 1 MiB, 10,000 values and 32 levels of nesting, checked by a byte scan before `JSON.parse`, so a hostile body costs about what a valid one does | Server-side validation of every field without a hand-written check per endpoint (US-05) |
| Pagination | Cursor pagination over keyset queries, such as `WHERE (created_at, id) < ($1, $2)`; `cursor` and `limit` (1 to 100, 25 by default) parameters, `items` and `next_cursor` in the answer; the cursor is opaque base64url and checked like any input | Pages stay correct while rows are added, and a deep page costs no more than the first (US-05) |
| Database | PostgreSQL 16+ through `pg` (node-postgres) and Kysely, a typed SQL query builder without an ORM; the table types are generated by `kysely-codegen` from a database built by the migrations, and CI fails when the committed types differ; SQL migrations in `server/migrations/`, shipped in the image and applied at startup in one transaction under an advisory lock by a runner of about 50 lines; each story adds its tables from the data model in [database.md](database.md) to the one migration, edited in place until the first release | Plain SQL, compile-time checked, no ORM; no migration library to trust |
| Search | PostgreSQL full-text search plus `pgvector` (HNSW index) | No separate search service |
| Live updates | Server-Sent Events; fan-out across instances with PostgreSQL `LISTEN/NOTIFY` on one dedicated `pg` connection per instance | Works behind any proxy; no Redis needed |
| Background jobs | PostgreSQL table claimed with `FOR UPDATE SKIP LOCKED` and leased for the job's timeout plus a minute; it is also the transactional outbox, since `enqueue` writes in the caller's transaction. Each claim counts an attempt and fences the outcome, so a late instance cannot overwrite a newer try. A failed try waits 30 s, doubling up to 1 h; after 8 tries by default the job is kept as failed; a finished job is deleted. Payloads hold IDs only; delivery is at least once, so handlers are idempotent. Written in-house rather than with a queue library, because the outbox needs the caller's transaction | Survives restarts; no extra service (US-06) |
| LLM access | Official `openai` TypeScript SDK with a configurable base URL (OpenAI, DeepInfra, Sail Research, local), using the Responses API or Chat Completions per provider; official `@anthropic-ai/sdk`, also with a configurable base URL, for providers that serve the Messages API | Official clients; one adapter per API family covers every provider of that family |
| Email | SMTP with `nodemailer` (no dependencies of its own); IMAP polling with `imapflow`, chosen with US-35 since it brings 23 of the server's 59 packages | No vendor lock-in |
| Crypto | Everything from `node:crypto`, with no package: Argon2id with `crypto.argon2` (built in since Node.js 24.7; 19 MiB, 2 passes, at most 4 hashes at once), AES-256-GCM with keys derived by HKDF-SHA256, `timingSafeEqual` for comparisons | Proven primitives only; no native add-on, so no dependency needs a build script |
| Staff sign-in | Access tokens are HS256 JWTs (`jose`, no dependencies of its own), valid 15 minutes, signed with a key derived from the master key by HKDF-SHA256; refresh tokens are 32 random bytes, stored as SHA-256 hashes, valid 7 days, replaced at each use within a sign-in of at most 30 days, and a replaced token used again revokes its whole sign-in. Each request checks that the account is active and its sign-in live, and reads the role then. Every operation declares its `security` in the contract and the router refuses to start on one that does not | No cookies; signing out, a password change, a role change or a deactivation applies at once; no operation is public by omission (US-08) |
| Stored secrets | Sealed by the `SecretBox` with a master key from the environment, each in a `bytea` column of its own named `*_encrypted`; the sealed value names its key, and after a key rotation the startup re-encrypts these columns, found by their name | Only ciphertext in the database and its backups (US-02); rotation needs no tool beyond a restart |
| File storage | Local disk, or S3-compatible storage through `aws4fetch` (request signing over `fetch`, no dependencies) rather than the AWS SDK; files encrypted before they leave the server | A few hundred lines instead of a large SDK tree (US-27) |
| Front end | TypeScript, Preact and Vite; translations in JSON; shared component library for the customer and admin apps | Small bundle (React-style API in about 4 KB), familiar to contributors and AI agents |
| Logs | A small JSON logger in `server/src/logging/` writing one line per event to stdout, with the request ID carried by `AsyncLocalStorage` | Structured logs without a logging library (US-04) |
| Tests | `node:test`, the runner built into Node.js; integration tests against a real PostgreSQL 18 with pgvector (the Docker Compose service locally, a service container in CI), one disposable database per test file; Playwright for the web apps, from a separate origin | Real database in tests, no test framework to install; end-to-end checks of key flows |
| Package manager | pnpm 12, pinned with its hash in `packageManager`; settings in `pnpm-workspace.yaml` (see the supply-chain section) | Install-time protections that npm lacks: blocked build scripts, release-age delay, trust policy |
| Container | Multi-stage build: dependencies installed from the lockfile with scripts blocked, web apps built, then copied with production dependencies only into a minimal Node.js 26 image run as a non-root user on a read-only file system, with the Node.js permission model on; Docker Compose with PostgreSQL and pgvector | Small attack surface; one command to install. The image size is measured in US-01 (expected around 150 MB, against about 19 MB for a Go binary) |

```
escale/
  package.json          workspace root: scripts only, no runtime dependencies
  pnpm-workspace.yaml   workspace and supply-chain settings
  pnpm-lock.yaml        lockfile, installed with --frozen-lockfile everywhere
  .node-version         Node.js version for developers and CI
  api/openapi.yaml      API contract, read at startup for the request validation
  server/               @escale/server (private): run directly from its .ts files
    src/main.ts         composition root
    src/cli.ts          operator commands (setup-link)
    src/domain/         entities, value objects, ports (interfaces)
    src/app/            services, one folder per module
    src/app/jobs/       job runner: handlers by kind, retries with backoff
    src/rest/           router built from the contract, handlers, middleware, SSE
    src/infra/postgres/ repositories, job queue and outbox, search, notify; db.d.ts holds the types kysely-codegen generates
    src/infra/llm/      OpenAI-compatible and Anthropic-compatible adapters, decorators
    src/infra/crypto/   SecretBox (AES-256-GCM), PasswordHasher (Argon2id, bounded in number at once), AccessTokens (HS256 JWT)
    src/infra/clock/    the system clock behind the Clock port
    src/infra/email/  src/infra/files/  src/infra/host/
    src/config/         configuration from the environment, validated at boot
    src/logging/        structured JSON logs, request IDs
    migrations/         SQL migrations, applied at startup
    test/               node:test suites; architecture.test.ts enforces the layer rules on every import; helpers for disposable databases (pgtest) and a clock tests move (fakeclock)
  deploy/postgres/      database initialization for Docker Compose
  web/
    sdk/                @escale/sdk (generated types and helpers; no runtime dependencies; published to npm)
    customer/  admin/   Preact apps on @escale/sdk only, served as static files
  docs/                 README.md (index of the documentation)
    guides/             operations.md, api.md
    references/         backlog.md, architecture.md, database.md
    diagrams/           PlantUML sources (*.puml)
    images/             PNG renders of the diagrams
```

The architecture test keeps the hexagon honest: `src/domain/` imports nothing from `app/`, `rest/` or `infra/` and no npm package, `src/app/` imports no adapter, and only `src/infra/` and `src/rest/` import the third-party packages they wrap. A package therefore reaches the business rules only through a port.

### Dependencies and the npm supply chain

npm is the largest package registry and the most attacked one: in 2025 and 2026, phished maintainer accounts published malicious versions of popular packages, and self-spreading malware ran from install scripts to steal tokens and publish itself further. A Go server pulls a few modules with no install step; a Node.js server inherits this risk by default. Escale reduces it in four layers: fewer packages, no code at install, no fresh or downgraded versions, and a smaller blast radius if one gets through.

**What the server depends on.** Checked on 18 Dec 2026 by installing the server's 12 direct runtime packages with scripts disabled: 59 packages in all, none with an install script and none with a native add-on. Seven of the 12 declare no dependencies of their own (`hono`, `@hono/node-server`, `kysely`, `jose`, `nodemailer`, `aws4fetch`, `openai`); `imapflow` brings 23 of the 59 and `pg` 15. The development tools (TypeScript, Vite, Preact, Playwright, `openapi-typescript`, `kysely-codegen`) add 83 packages, also without install scripts; Playwright's browsers are downloaded by an explicit command, not at install.

| Threat | Control | Where it is enforced |
| --- | --- | --- |
| A dependency runs code at install (`preinstall`, `install`, `postinstall`, a git dependency's `prepare`) | `strictDepBuilds: true` and an empty `allowBuilds`: no dependency may run a script, and an install that meets a new one fails. Nothing needs one, since Argon2id comes from `node:crypto` | `pnpm-workspace.yaml`; every install |
| A malicious version published from a stolen account, usually found and removed within hours or days | `minimumReleaseAge: 10080`: a version is installed only once it is 7 days old. An urgent security fix is let through by name and exact version in `minimumReleaseAgeExclude`, with a comment and an issue to remove the entry | `pnpm-workspace.yaml`; Renovate is set to the same delay |
| A version published by a weaker path than the previous ones (by hand instead of from trusted publishing, without provenance) | `trustPolicy: no-downgrade`: the install fails; an exception is reviewed like a new dependency | `pnpm-workspace.yaml` |
| Code fetched from outside the registry (git repositories, tarball URLs) | `blockExoticSubdeps: true` for transitive dependencies, and a rule that direct dependencies come from the npm registry only; CI fails when the lockfile resolves anything else | `pnpm-workspace.yaml`; CI check on `pnpm-lock.yaml` |
| A lockfile changed silently, or an install that resolves differently from the review | `pnpm install --frozen-lockfile` in CI and in the image build; a change to `pnpm-lock.yaml` is reviewed like code; pnpm 12 rejects unknown settings, so a misspelt protection fails loudly instead of being ignored | CI, Dockerfile, review |
| A typosquat or an unvetted package added by a contributor or an AI agent | A new dependency is a reviewed change with its reason in the pull request: maintainers, age, weekly downloads, own dependencies, install scripts, provenance, and whether 50 lines of our own would do. Runtime dependencies stay under 15 direct packages; `@escale/sdk` has none | Review checklist in CONTRIBUTING.md |
| A known vulnerability in an installed version | `pnpm audit --prod` fails CI on high and critical advisories; Dependabot alerts on; updates come as grouped weekly pull requests that respect the release-age delay | CI, GitHub settings |
| A tampered package manager | pnpm's version and hash pinned in `packageManager`; CI installs exactly that version | `package.json`, CI |
| A malicious package that does get installed | Limits on what it can reach: the server runs as a non-root user on a read-only file system, with the Node.js permission model on (`--permission`, file reads limited to the application, writes to the upload folder, no child processes, workers or native add-ons); CI build jobs hold no publishing secret | Dockerfile, CI |
| The SDK published by Escale becoming the attack vector | `@escale/sdk` is published only from CI through npm trusted publishing (OIDC, no long-lived token), with provenance; maintainer accounts use two-factor authentication with a security key | Release workflow, npm account |

**What these layers do not cover.** The permission model is a seat belt, not a sandbox: Node.js trusts the code it runs, network access is all or nothing, and a malicious package inside the process can read the master key from memory. Network egress can be narrowed further by the operator (a firewall allowing only the database, SMTP, IMAP, the LLM providers and the host); the documentation says so, but Escale cannot enforce it. The real defence is that a bad version is not installed in the first place, which is why the install-time rules are strict and the dependency list short.

```yaml
# pnpm-workspace.yaml
packages:
  - server
  - web/*
minimumReleaseAge: 10080        # 7 days
trustPolicy: no-downgrade
blockExoticSubdeps: true
strictDepBuilds: true
allowBuilds: {}                 # no dependency runs scripts
```

### Class diagram

The UML class diagram reads left to right like the architecture: clients (Escale's own web apps next to a host app's pages, all on the SDK), composition root, presentation, application, domain (model and ports), then the infrastructure adapters, which sit right of the ports they implement. Every pattern is a stereotype, colours mark the layers, sensitive data stores and trust boundaries (legend at the bottom right). Arrows from services to ports are left out because each dependency is the type of a field. Source: [diagrams/class-diagram.puml](../diagrams/class-diagram.puml).

![Escale class diagram: clients, layers, ports, adapters and trust boundaries](../images/class-diagram.png)

### Critical flow: chat to ticket to email

The flow that crosses the most trust boundaries, in order:

1. **Sign-in (TB2):** the host app's back end signs a short-lived token; Escale checks signature, audience and expiry, stores only external ID, email, name and language, and returns a short-lived access token and a rotating refresh token, as for every client, Escale's own web apps included. Only origins on the CORS allow-list may call.
2. **Question (TB1):** middleware adds a request ID, applies rate limits, authenticates and validates; the input guard runs, then the question is saved before any model call.
3. **Search and detection, in parallel:** full-text and vector search in PostgreSQL while the cheap detection model classifies the question. Below the score threshold, the assistant says it cannot answer reliably and offers support, with no answer-model call.
4. **Answer (TB3):** the answer model receives a redacted, metered prompt with delimited sources; the reply streams by SSE sentence by sentence, each sentence checked by the output guard before it is sent, labelled and marked as AI. No email.
5. **Ticket proposal:** if the verdict says important problem, the assistant proposes a ticket with the category prefilled.
6. **Ticket:** after the customer confirms, the ticket, its chat link and a `TicketCreated` job are saved in one transaction (unit of work and outbox).
7. **Reply email:** when an agent replies, the message and a `TicketReplied` job are saved together; the notification service schedules one email per ticket 2 minutes later, so replies in between are grouped, then sends a summary with a link in the customer's language.

![Escale sequence diagram: chat to ticket to email](../images/sequence-chat-to-ticket.png)

Source: [diagrams/sequence-chat-to-ticket.puml](../diagrams/sequence-chat-to-ticket.puml).

### Traceability

Every story maps to the classes that implement it, and every class serves at least one story.

| Module | Main classes | Stories |
| --- | --- | --- |
| Platform | `Main`, `Config`, `Router`, `Middleware`, `HealthHandler`, PostgreSQL repositories and `Migrations`, `UnitOfWork`, `PgUnitOfWork`, `SecretBox`, `AESGCMSecretBox`, `SecretReencryption`, `JobQueue`, `JobStore`, `PgJobQueue`, `JobRunner`, `JobHandler`, `Clock`, `SystemClock`, `CaptchaVerifier`, `SiteverifyCaptcha` | US-01 to US-07, US-51 |
| Identity | `AuthService`, `StaffService`, `CustomerIdentityService`, `AuthHandler`, `StaffHandler`, `StaffUser`, `StaffPrincipal`, `Role`, `AccessTokens`, `HMACAccessTokens`, `APIKey`, `Customer`, `PasswordHasher`, `Argon2idHasher`, `JWTHostTokenVerifier`, `ContactService`, `ContactRequest` | US-08 to US-12 |
| LLM access | `ModelRouter`, `LLMProvider`, `OpenAICompatibleProvider`, `AnthropicCompatibleProvider`, `FallbackProvider`, `RedactingProvider`, MeteringProvider | US-07, US-13, US-14 |
| Knowledge and FAQ | `KnowledgeService`, `KnowledgeHandler`, `Article`, `SearchIndex`, `PgSearchIndex` | US-15, US-16, US-52 |
| Assistant and chat | `AssistantService`, `GuardPipeline`, `ChatHandler`, `Chat`, `ChatMessage`, `HostGateway`, `HTTPHostGateway` | US-17 to US-22 |
| Tickets | `TicketService`, `TicketHandler`, `Ticket`, `TicketMessage`, `AuthorKind`, `TicketStatus`, `PgTicketRepository`, UnitOfWork, PgUnitOfWork, `SLAService` | US-23 to US-26, US-28 to US-32 |
| Files | `AttachmentService`, `Attachment`, `FileStorage`, `LocalFileStorage`, `S3FileStorage`, `EncryptingFileStorage`, `MalwareScanner`, `ClamAVScanner` | US-27 |
| Events and email | `DomainEvent`, `EventPublisher`, `PgOutboxPublisher`, `NotificationService`, `EmailSender`, `SMTPEmailSender`, `InboundEmailService`, `MailboxReader`, `IMAPMailboxReader`, `DNSResolver`, `RealtimeBroker`, `PgNotifyBroker`, `EventStreamHandler`, LiveUpdateService, `WebhookService` | US-26 (live updates), US-33 to US-36, US-45 |
| Announcements | `AnnouncementService`, `AnnouncementHandler`, `Announcement`, `Subscription` | US-37 to US-39 |
| Administration | `AdminHandler`, `SettingsService`, `AuditService`, `AuditLog`, `ReportService`, `Rating` | US-43, US-44, US-48 to US-50 |
| Privacy | `PrivacyService`, `PrivacyHandler`, `RetentionService` | US-46, US-47 |
| Front ends (TypeScript) | `@escale/sdk`, customer app, admin app, widget | US-40 to US-42, US-44, and the screens of US-25, US-26, US-29, US-30 |

## Feasibility

**Status: complete, no blocker.** Every technical choice was checked against current documentation on 8 Dec 2026, and the TypeScript stack again on 18 Dec 2026. Nothing prevents the design; the LLM API format, the Anthropic adapter and the TypeScript version needed a change, and the other findings become implementation rules.

| Check | Finding | Effect on the conception |
| --- | --- | --- |
| LLM API format | OpenAI recommends the Responses API for new projects and keeps Chat Completions supported, but [tool calling with reasoning models is limited on Chat Completions](https://developers.openai.com/api/docs/guides/migrate-to-responses?site_locale=en). [Sail Research](https://docs.sailresearch.com/support) serves Responses, Chat Completions and Anthropic Messages, and recommends Responses; [DeepInfra](https://docs.deepinfra.com/chat/overview) serves Chat Completions and Responses at the same base URL | **Changed.** The OpenAI-compatible adapter speaks both formats, chosen per provider by an "API style" setting (Responses by default, Chat Completions as fallback) and confirmed by the capability test (US-13) |
| Anthropic models | Checked on 11 Dec 2026: Anthropic's [OpenAI SDK compatibility](https://platform.claude.com/docs/en/api/openai-sdk) is "not considered a long-term or production-ready solution"; it ignores `strict` on tool definitions and does not support prompt caching. [Sail Research](https://docs.sailresearch.com/support) also serves the Messages format | **Changed.** US-14 becomes an Anthropic-compatible adapter: the official Anthropic SDK (`@anthropic-ai/sdk` since 18 Dec 2026) with a configurable base URL, so Anthropic and any provider of the Messages API are set like OpenAI-compatible ones, by base URL, key and model |
| Runtime | Checked on 18 Dec 2026: [Node.js 26 entered LTS on 28 Oct 2026](https://www.linuxcompatible.org/story/nodejs-26130-lithium-reaches-lts-support-through-april-2029/) and is supported until April 2029; it is the last line of the twice-yearly schedule, and from Node.js 27 [every yearly release becomes LTS](https://nodejs.org/blog/announcements/evolving-the-nodejs-release-schedule). [Type stripping is stable](https://nodejs.org/api/typescript.html) since Node.js 24.12 and 25.2: Node runs `.ts` files that use only erasable syntax, ignores `tsconfig.json` and refuses TypeScript inside `node_modules` | Holds. Rules: Node.js 26 in `.node-version` and the image; `erasableSyntaxOnly` in `tsconfig.json`, so enums, namespaces and parameter properties are refused at type check; relative imports name the `.ts` file |
| TypeScript version | TypeScript 7.1 (the native compiler) is the latest release, but its package has no JavaScript API, and `openapi-typescript` 7.13 requires TypeScript 5 or later through that API (peer range `^5.x`) | **Changed.** TypeScript pinned to 6.0, the last JavaScript-based compiler; moving to 7 is reviewed once the code generators support it |
| OpenAPI 3.1 types and validation | `openapi-typescript` 7.13 generates types from OpenAPI 3.1; [Ajv](https://ajv.js.org/json-schema.html) validates JSON Schema 2020-12, the dialect of OpenAPI 3.1, through its `ajv/dist/2020` build | Holds. Rules: keep the spec to common 3.1 features; pin the generator; validation schemas compiled once per operation at startup |
| Password hashing | Node.js 24.7 added [`crypto.argon2`](https://nodejs.org/en/blog/release/v24.7.0) with the Argon2id variant | Holds, and removes the only package that needed a native build: Argon2id comes from `node:crypto` |
| npm supply chain | Checked on 18 Dec 2026: the 12 direct runtime packages install as 59 packages, none with an install script or a native add-on; the development tools add 83 more, none with an install script. [pnpm 11 made its protections default](https://pnpm.io/blog/releases/11.0) (`minimumReleaseAge` of one day, `blockExoticSubdeps`, `strictDepBuilds`, and `allowBuilds` in place of `onlyBuiltDependencies`); [`trustPolicy: no-downgrade`](https://pnpm.io/supply-chain-security) fails an install when a package's trust level drops; [pnpm 12](https://pnpm.io/blog/releases/12.0), a rewrite in Rust, keeps pnpm 11's settings and lockfile and reports unknown settings. The [Node.js permission model](https://nodejs.org/api/permissions.html) is stable, but Node.js still trusts the code it runs | Holds. Rules in [Dependencies and the npm supply chain](#dependencies-and-the-npm-supply-chain): pnpm 12, release age raised to 7 days, trust policy on, no build scripts, frozen lockfile, permission model as defence in depth only |
| Vector search | The conception cited [pgvector 0.8.2](https://pgxn.org/dist/vector/CHANGELOG.html) (Feb 2026); the latest 0.8 release is 0.8.7, and [1.0.0](https://github.com/pgvector/pgvector/blob/master/CHANGELOG.md) (8 Dec 2026) enables iterative index scans by default. [Iterative index scans](https://www.postgresql.org/about/news/pgvector-080-released-2952/) keep filtered searches (by language) from returning too few results | Holds. Rule: enable `hnsw.iterative_scan`; at knowledge-base scale (thousands of chunks) exact search is also acceptable. Docker Compose and the tests pin 0.8.7 on PostgreSQL 18; moving to 1.0 is reviewed with US-16 |
| Extension privileges | pgvector is not a trusted extension: only a superuser can create it (checked on 10 Dec 2026) | Holds. Rule: a superuser creates it once at install (`deploy/postgres/initdb` does it for Docker Compose; the README tells operators of their own PostgreSQL), and Escale's role stays without superuser rights (US-03). Migration 0001 then only checks it is there |
| Typed SQL with vectors | Kysely has no `vector` type: vector values are passed as text (`'[0.1,0.2,…]'::vector`) through its `sql` template, and `kysely-codegen` maps unknown column types to `unknown` | Holds. Rule: the few vector queries in `PgSearchIndex` are written by hand with the `sql` template and a typed result; embeddings are inserted one row per chunk |
| Live updates across instances | PostgreSQL [`NOTIFY` payloads must stay under 8000 bytes](https://postgresql.org/docs/18/sql-notify.html) and only reach listeners on the same database | Holds. Rule: notifications carry IDs only; each instance keeps one dedicated listening connection |
| AI Act | Article 50 transparency obligations [apply since 2 August 2026](https://www.goodwinlaw.com/en/insights/publications/2026/08/alerts-technology-dpc-eu-ai-act-transparency-obligations-now-in-force), and the Digital Omnibus left them in place | Holds: the assistant label (US-17) covers disclosure. Added rule: every AI-written message is also marked in machine-readable form (`author.kind = ai_assistant` in the API, a data attribute in HTML, a header in emails). Legal confirmation advised |
| Front-end budget | Preact's core is [about 3 to 4 kB gzipped](https://www.syncfusion.com/blogs/post/preact-vs-react.aspx) | Holds: the 150 KB budget (US-41) leaves ample room |
| Email delivery | [Gmail and Yahoo require SPF or DKIM on every sender, and DMARC for senders in volume](https://gauravtiwari.org/docs/core-support/guides/make-ticket-replies-land-in-the-inbox/) | Holds. Proposal for the maintainer: raise US-36 (email setup check) from Should to Must, since lost replies break the reliability criterion |

**Still to measure, not to research:** the 1 GB memory target and the 1M requests a month load test are verified by the install and load tests in CI (US-51), not by documents.
