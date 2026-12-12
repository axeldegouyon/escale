# Escale: architecture and feasibility

Last updated: 12 Dec 2026. The stories referred to as US-nn are in [backlog.md](backlog.md); the diagram sources are in [diagrams/](diagrams/) and their renders in [images/](images/).

## Architecture

**Status: validated by the maintainer on 8 Dec 2026; open to revision during development.** Escale is a modular monolith built on a hexagonal (ports and adapters) architecture: one Go binary whose business rules know nothing about PostgreSQL, SMTP, LLM providers or the host. Each of those sits behind an interface owned by the domain, so a provider, a storage or a database adapter can change without touching the rules. The instances are stateless, so scaling from 1 to 1M+ requests a month means adding instances.

**Escale's own web apps get no privileges.** The customer and admin apps are static files built only on `@escale/sdk`, exactly like the pages of a headless host app: same `/v1` endpoints, same bearer tokens, same CORS allow-list, same rate limits. The binary serves their files and nothing else; there is no private endpoint, no session cookie and no server-side rendering. The one endpoint outside the API is the Prometheus `/metrics`, for operators, on a listener of its own that is off by default. CI enforces this twice: every route must appear in the OpenAPI spec, and the apps' end-to-end tests run from a separate origin.

### At a glance

![Architecture at a glance: layers, ports, adapters and trust boundaries](images/architecture-overview.png)

Requests cross TB1 or TB2 into the HTTP layer, application services apply the use cases, and the domain owns the rules and the ports. Adapters plug each port into its outside system; arrows point inward, so no rule depends on PostgreSQL, a provider or the host app.

### Patterns

Each pattern earns its place by solving a problem in the backlog and passing the abstraction test (a second implementation exists or is planned, a test needs a substitute, an external system is isolated, or a security boundary is enforced).

| Pattern | Where | Why | Abstraction test |
| --- | --- | --- | --- |
| Hexagonal (ports and adapters) | Whole server | Business rules stay independent of PostgreSQL, SMTP, LLMs, files and the host | Isolates every external system |
| Modular monolith | `internal/app` modules | One binary to self-host; clear module borders allow extraction later if one part must scale alone | Architectural choice |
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
| Dependency Injection | `cmd/escale` composition root | Concrete adapters chosen from configuration in one place | Enables test substitutes |

**Left out on purpose:** no ORM (typed SQL instead), no message broker (a PostgreSQL queue handles 1M requests a month), no event sourcing, no microservices. Each can be added later if measurements demand it.

### Technical choices

Few dependencies, each well maintained; step 4 checks each one before code starts.

| Concern | Choice | Reason |
| --- | --- | --- |
| HTTP server | Go 1.27 standard library (`net/http` routing patterns) | No framework to trust or upgrade |
| API contract | OpenAPI 3.1 written first, embedded in the binary; `oapi-codegen` for Go server interfaces; every request is validated against the same file before its handler runs, parameters with `kin-openapi` and JSON bodies with the JSON Schema 2020-12 engine it uses, compiled once per operation; `openapi-typescript` for SDK types | One source of truth for server, SDK, validation and docs |
| Request validation | Allow-list on every input: parameters, body fields and query parameter names; a test refuses a contract whose request field has no bound (length, range, item count, closed object) or an unchecked format; failures answer 422 with the invalid fields, never the values; a JSON body holds at most 1 MiB, 10,000 values and 32 levels of nesting, checked by a byte scan before decoding, so a hostile body costs about what a valid one does | Server-side validation of every field without a hand-written check per endpoint (US-05) |
| Pagination | Cursor pagination over keyset queries, such as `WHERE (created_at, id) < ($1, $2)`; `cursor` and `limit` (1 to 100, 25 by default) parameters, `items` and `next_cursor` in the answer; the cursor is opaque base64url and checked like any input | Pages stay correct while rows are added, and a deep page costs no more than the first (US-05) |
| Database | PostgreSQL 16+ with `pgx`, typed queries generated by `sqlc` (v1.31.1, pinned in `internal/infra/postgres/generate.go`) from `internal/infra/postgres/queries/*.sql`, SQL migrations embedded in the binary and applied at startup in one transaction under an advisory lock; each story adds its tables from the data model in [database.md](database.md) to the one migration, edited in place until the first release | Plain SQL, compile-time checked, no ORM; no migration library to trust |
| Search | PostgreSQL full-text search plus `pgvector` (HNSW index) | No separate search service |
| Live updates | Server-Sent Events; fan-out across instances with PostgreSQL `LISTEN/NOTIFY` | Works behind any proxy; no Redis needed |
| Background jobs | PostgreSQL table claimed with `FOR UPDATE SKIP LOCKED` and leased for the job's timeout plus a minute; it is also the transactional outbox, since `Enqueue` writes in the caller's transaction. Each claim counts an attempt and fences the outcome, so a late instance cannot overwrite a newer try. A failed try waits 30 s, doubling up to 1 h; after 8 tries by default the job is kept as failed; a finished job is deleted. Payloads hold IDs only; delivery is at least once, so handlers are idempotent | Survives restarts; no extra service (US-06) |
| LLM access | Official `openai-go` SDK with a configurable base URL (OpenAI, DeepInfra, Sail Research, local), using the Responses API or Chat Completions per provider; `anthropic-sdk-go`, also with a configurable base URL, for providers that serve the Messages API | Official clients; one adapter per API family covers every provider of that family |
| Email | SMTP to any provider | No vendor lock-in |
| Crypto | Argon2id (`golang.org/x/crypto`, 19 MiB, 2 passes, at most 4 hashes at once); AES-256-GCM with keys derived by HKDF-SHA256, from the standard library | Proven primitives only |
| Staff sign-in | Access tokens are HS256 JWTs (`golang-jwt/jwt/v5`), valid 15 minutes, signed with a key derived from the master key by HKDF-SHA256; refresh tokens are 32 random bytes, stored as SHA-256 hashes, valid 7 days, replaced at each use within a sign-in of at most 30 days, and a replaced token used again revokes its whole sign-in. Each request checks that the account is active and its sign-in live, and reads the role then. Every operation declares its `security` in the contract and the router refuses to start on one that does not | No cookies; signing out, a password change, a role change or a deactivation applies at once; no operation is public by omission (US-08) |
| Stored secrets | Sealed by the `SecretBox` with a master key from the environment, each in a `bytea` column of its own named `*_encrypted`; the sealed value names its key, and after a key rotation the startup re-encrypts these columns, found by their name | Only ciphertext in the database and its backups (US-02); rotation needs no tool beyond a restart |
| Front end | TypeScript, Preact and Vite; translations in JSON; shared component library for the customer and admin apps | Small bundle (React-style API in about 4 KB), familiar to contributors and AI agents |
| Metrics | Prometheus `client_golang` on a listener of its own, off unless `ESCALE_METRICS_ADDR` is set; route patterns as labels, never paths, and unusual methods grouped | The standard client; the metrics never share the public port, hold no personal data, and a client cannot create series at will (US-04) |
| Tests | Go `testing` with Testcontainers for PostgreSQL; Playwright for the web apps | Real database in tests; end-to-end checks of key flows |
| Container | Multi-stage build to a distroless static image run as a non-root user; Docker Compose with PostgreSQL and pgvector | Small attack surface (an image of about 19 MB); one command to install |

```
escale/
  cmd/escale/          composition root (main.go)
  api/openapi.yaml     API contract, embedded for the request validation
  migrations/          SQL migrations (embedded)
  internal/
    domain/            entities, value objects, ports (interfaces)
    app/               services, one folder per module
    app/jobs/          job runner: handlers by kind, retries with backoff
    rest/              handlers, middleware, SSE
    infra/postgres/    repositories, job queue and outbox, search, notify; queries/ holds the SQL and the code sqlc generates
    infra/llm/         OpenAI-compatible and Anthropic-compatible adapters, decorators
    infra/aesgcm/      SecretBox: AES-256-GCM encryption of stored secrets
    infra/prom/        Prometheus metrics and their listener, off by default
    infra/clock/       the system clock behind the Clock port
    infra/argon2id/    PasswordHasher: Argon2id hashes, bounded in number at once
    infra/hmacjwt/     AccessTokens: HS256 JWT access tokens
    infra/email/  infra/files/  infra/host/
    config/            configuration from the environment, validated at boot
    logging/           structured JSON logs, request IDs
    architecture/      test that enforces the layer rules on every import
    testutil/          test helpers: disposable PostgreSQL databases (pgtest), a clock tests move (fakeclock)
  deploy/postgres/     database initialization for Docker Compose
  web/
    sdk/               @escale/sdk (generated types and helpers)
    customer/  admin/  Preact apps on @escale/sdk only, served as static files
  docs/                README.md, operations.md, api.md, backlog.md, architecture.md, database.md
    diagrams/          PlantUML sources (*.puml)
    images/            PNG renders of the diagrams
```

### Class diagram

The UML class diagram reads left to right like the architecture: clients (Escale's own web apps next to a host app's pages, all on the SDK), composition root, presentation, application, domain (model and ports), then the infrastructure adapters, which sit right of the ports they implement. Every pattern is a stereotype, colours mark the layers, sensitive data stores and trust boundaries (legend at the bottom right). Arrows from services to ports are left out because each dependency is the type of a field. Source: [diagrams/class-diagram.puml](diagrams/class-diagram.puml).

![Escale class diagram: clients, layers, ports, adapters and trust boundaries](images/class-diagram.png)

### Critical flow: chat to ticket to email

The flow that crosses the most trust boundaries, in order:

1. **Sign-in (TB2):** the host app's back end signs a short-lived token; Escale checks signature, audience and expiry, stores only external ID, email, name and language, and returns a short-lived access token and a rotating refresh token, as for every client, Escale's own web apps included. Only origins on the CORS allow-list may call.
2. **Question (TB1):** middleware adds a request ID, applies rate limits, authenticates and validates; the input guard runs, then the question is saved before any model call.
3. **Search and detection, in parallel:** full-text and vector search in PostgreSQL while the cheap detection model classifies the question. Below the score threshold, the assistant says it cannot answer reliably and offers support, with no answer-model call.
4. **Answer (TB3):** the answer model receives a redacted, metered prompt with delimited sources; the reply streams by SSE sentence by sentence, each sentence checked by the output guard before it is sent, labelled and marked as AI. No email.
5. **Ticket proposal:** if the verdict says important problem, the assistant proposes a ticket with the category prefilled.
6. **Ticket:** after the customer confirms, the ticket, its chat link and a `TicketCreated` job are saved in one transaction (unit of work and outbox).
7. **Reply email:** when an agent replies, the message and a `TicketReplied` job are saved together; the notification service schedules one email per ticket 2 minutes later, so replies in between are grouped, then sends a summary with a link in the customer's language.

![Escale sequence diagram: chat to ticket to email](images/sequence-chat-to-ticket.png)

Source: [diagrams/sequence-chat-to-ticket.puml](diagrams/sequence-chat-to-ticket.puml).

### Traceability

Every story maps to the classes that implement it, and every class serves at least one story.

| Module | Main classes | Stories |
| --- | --- | --- |
| Platform | `Main`, `Config`, `Router`, `Middleware`, `HealthHandler`, PostgreSQL repositories and `Migrations`, `UnitOfWork`, `PgUnitOfWork`, `SecretBox`, `AESGCMSecretBox`, `SecretReencryption`, `RequestObserver`, `PrometheusMetrics`, `JobQueue`, `JobStore`, `PgJobQueue`, `JobRunner`, `JobHandler`, `Clock`, `SystemClock`, `CaptchaVerifier`, `SiteverifyCaptcha` | US-01 to US-07, US-51 |
| Identity | `AuthService`, `StaffService`, `CustomerIdentityService`, `AuthHandler`, `StaffHandler`, `StaffUser`, `StaffPrincipal`, `Role`, `AccessTokens`, `HMACAccessTokens`, `APIKey`, `Customer`, `PasswordHasher`, `Argon2idHasher`, `JWTHostTokenVerifier`, `ContactService`, `ContactRequest` | US-08 to US-12 |
| LLM access | `ModelRouter`, `LLMProvider`, `OpenAICompatibleProvider`, `AnthropicCompatibleProvider`, `FallbackProvider`, `RedactingProvider`, MeteringProvider | US-07, US-13, US-14 |
| Knowledge | `KnowledgeService`, `KnowledgeHandler`, `Article`, `SearchIndex`, `PgSearchIndex` | US-15, US-16 |
| Assistant and chat | `AssistantService`, `GuardPipeline`, `ChatHandler`, `Chat`, `ChatMessage`, `HostGateway`, `HTTPHostGateway` | US-17 to US-22 |
| Tickets | `TicketService`, `TicketHandler`, `Ticket`, `TicketMessage`, `AuthorKind`, `TicketStatus`, `PgTicketRepository`, UnitOfWork, PgUnitOfWork, `SLAService` | US-23 to US-26, US-28 to US-32 |
| Files | `AttachmentService`, `Attachment`, `FileStorage`, `LocalFileStorage`, `S3FileStorage`, `EncryptingFileStorage`, `MalwareScanner`, `ClamAVScanner` | US-27 |
| Events and email | `DomainEvent`, `EventPublisher`, `PgOutboxPublisher`, `NotificationService`, `EmailSender`, `SMTPEmailSender`, `InboundEmailService`, `MailboxReader`, `IMAPMailboxReader`, `DNSResolver`, `RealtimeBroker`, `PgNotifyBroker`, `EventStreamHandler`, LiveUpdateService, `WebhookService` | US-26 (live updates), US-33 to US-36, US-45 |
| Announcements | `AnnouncementService`, `AnnouncementHandler`, `Announcement`, `Subscription` | US-37 to US-39 |
| Administration | `AdminHandler`, `SettingsService`, `AuditService`, `AuditLog`, `ReportService`, `Rating` | US-43, US-44, US-48 to US-50 |
| Privacy | `PrivacyService`, `PrivacyHandler`, `RetentionService` | US-46, US-47 |
| Front ends (TypeScript) | `@escale/sdk`, customer app, admin app, widget | US-40 to US-42, US-44, and the screens of US-25, US-26, US-29, US-30 |

## Feasibility

**Status: complete, no blocker; two adjustments applied to the conception.** Every technical choice was checked against current documentation on 8 Dec 2026. Nothing prevents the design; the LLM API format and the Go version needed a change, and four findings become implementation rules.

| Check | Finding | Effect on the conception |
| --- | --- | --- |
| LLM API format | OpenAI recommends the Responses API for new projects and keeps Chat Completions supported, but [tool calling with reasoning models is limited on Chat Completions](https://developers.openai.com/api/docs/guides/migrate-to-responses?site_locale=en). [Sail Research](https://docs.sailresearch.com/support) serves Responses, Chat Completions and Anthropic Messages, and recommends Responses; [DeepInfra](https://docs.deepinfra.com/chat/overview) serves Chat Completions and Responses at the same base URL | **Changed.** The OpenAI-compatible adapter speaks both formats, chosen per provider by an "API style" setting (Responses by default, Chat Completions as fallback) and confirmed by the capability test (US-13) |
| Anthropic models | Checked on 11 Dec 2026: Anthropic's [OpenAI SDK compatibility](https://platform.claude.com/docs/en/api/openai-sdk) is "not considered a long-term or production-ready solution"; it ignores `strict` on tool definitions and does not support prompt caching. [Sail Research](https://docs.sailresearch.com/support) also serves the Messages format | **Changed.** US-14 becomes an Anthropic-compatible adapter: `anthropic-sdk-go` with a configurable base URL, so Anthropic and any provider of the Messages API are set like OpenAI-compatible ones, by base URL, key and model |
| Go version | The latest [official OpenAI Go SDK](https://developers.openai.com/api/reference/go) requires Go 1.26 or later | **Changed.** Toolchain set to Go 1.27 in `go.mod`; CI uses the latest patch release |
| OpenAPI 3.1 code generation | [oapi-codegen v2.8.0](https://github.com/oapi-codegen/oapi-codegen/releases) added initial OpenAPI 3.1 support. Checked in the foundation on 10 Dec 2026: v2.9.0 generates the strict `net/http` server from the 3.1 spec (type unions, `const`), and [kin-openapi](https://github.com/getkin/kin-openapi) v0.154.0 loads the 3.1 spec and validates requests against it | Holds. Rule: keep the spec to common 3.1 features and pin the generator version (v2.9.0, in `internal/rest/generate.go`) |
| Vector search | The conception cited [pgvector 0.8.2](https://pgxn.org/dist/vector/CHANGELOG.html) (Feb 2026); the latest 0.8 release is 0.8.7, and [1.0.0](https://github.com/pgvector/pgvector/blob/master/CHANGELOG.md) (8 Dec 2026) enables iterative index scans by default. [Iterative index scans](https://www.postgresql.org/about/news/pgvector-080-released-2952/) keep filtered searches (by language) from returning too few results | Holds. Rule: enable `hnsw.iterative_scan`; at knowledge-base scale (thousands of chunks) exact search is also acceptable. Docker Compose and the tests pin 0.8.7 on PostgreSQL 18; moving to 1.0 is reviewed with US-16 |
| Extension privileges | pgvector is not a trusted extension: only a superuser can create it (checked on 10 Dec 2026) | Holds. Rule: a superuser creates it once at install (`deploy/postgres/initdb` does it for Docker Compose; the README tells operators of their own PostgreSQL), and Escale's role stays without superuser rights (US-03). Migration 0001 then only checks it is there |
| Typed SQL with vectors | sqlc and pgx work with [pgvector-go](https://pkg.go.dev/github.com/pgvector/pgvector-go); open issues on [nullable vector parameters](https://github.com/sqlc-dev/sqlc/issues/3497) and [vector arrays](https://github.com/pgvector/pgvector-go/issues/20) | Holds. Rule: the few vector queries in `PgSearchIndex` are written by hand; embeddings are inserted one row per chunk |
| Live updates across instances | PostgreSQL [`NOTIFY` payloads must stay under 8000 bytes](https://postgresql.org/docs/18/sql-notify.html) and only reach listeners on the same database | Holds. Rule: notifications carry IDs only; each instance keeps one dedicated listening connection |
| AI Act | Article 50 transparency obligations [apply since 2 August 2026](https://www.goodwinlaw.com/en/insights/publications/2026/08/alerts-technology-dpc-eu-ai-act-transparency-obligations-now-in-force), and the Digital Omnibus left them in place | Holds: the assistant label (US-17) covers disclosure. Added rule: every AI-written message is also marked in machine-readable form (`author.kind = ai_assistant` in the API, a data attribute in HTML, a header in emails). Legal confirmation advised |
| Front-end budget | Preact's core is [about 3 to 4 kB gzipped](https://www.syncfusion.com/blogs/post/preact-vs-react.aspx) | Holds: the 150 KB budget (US-41) leaves ample room |
| Email delivery | [Gmail and Yahoo require SPF or DKIM on every sender, and DMARC for senders in volume](https://gauravtiwari.org/docs/core-support/guides/make-ticket-replies-land-in-the-inbox/) | Holds. Proposal for the maintainer: raise US-36 (email setup check) from Should to Must, since lost replies break the reliability criterion |

**Still to measure, not to research:** the 1 GB memory target and the 1M requests a month load test are verified by the install and load tests in CI (US-51), not by documents.
