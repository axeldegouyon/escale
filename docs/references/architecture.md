# Escale: architecture and feasibility

## Architecture

**Security lives in one place: the tool gateway.** Agents never call the host app, the database or Escale's services directly. Every tool call, from an Escale agent or from an outside MCP client, goes through `ToolGateway`, which applies the same ordered policy and the security floors of the [backlog](backlog.md#security-floors). The model proposes; the gateway decides.

### Escale Core and the Escale Web template

Escale ships as two products, separate in the repository, the images, the releases and this documentation:

| | Escale Core | Escale Web template |
| --- | --- | --- |
| What it is | The server: agents, chat, tool gateway, procedures, tickets, knowledge, email, reports | A ready-made front end: the customer app (chat first, then tickets), the admin app (admin agent chat and review screens) and the chat widget |
| Interfaces | REST API `/v1` with Server-Sent Events for live updates, signed webhooks, the JS SDK `@escale/sdk`; optionally the MCP endpoint `/mcp` for tools | None of its own: it uses only the SDK |
| User interface | None: the Core serves no page and no static file | All of it, as static files |
| Packages | `core/server` (image `escale-core`), `core/sdk` (npm `@escale/sdk`) | `template/customer`, `template/admin`, `template/widget` (image `escale-web`) |
| Who needs it | Every installation | Hosts that want Escale's screens; a headless host app like Sesamind skips it |

**The Web template gets no privileges.** It is built only on `@escale/sdk`, exactly like the pages of a headless host app: same `/v1` endpoints, same bearer tokens, same CORS allow-list, same rate limits. There is no private endpoint, no session cookie and no server-side rendering. The one endpoint outside the OpenAPI contract is `/mcp`, which follows the MCP specification instead and reaches the same gateway. CI enforces this three times: every other route must appear in the OpenAPI spec, the template's end-to-end tests run from a separate origin, and the template's packages may import nothing from `core/server`.

**The chat comes first.** The conversation API and its event stream (`text`, `tool_progress`, `action`, `resolution`, `handover`, `client_tool`) are the Core's main surface; tickets, actions and emails are reached from the chat before anywhere else, and the SDK's chat client is what both the Web template and a headless host app render.

### At a glance

![Architecture at a glance: clients, agents, tool gateway, connectors and trust boundaries](../images/architecture.png)

Clients, the Web template among them, cross TB1 into the Core's API, the MCP endpoint or the SSE streams; the host app also receives webhooks. The agent runtime runs one profile per audience and reaches the outside world only through the tool gateway, whose connectors cross TB4 into the host app; models are reached across TB3. Source: [diagrams/architecture.puml](../diagrams/architecture.puml).

| Boundary | Between | Main controls |
| --- | --- | --- |
| TB1 | Internet and Escale's API, MCP endpoint and streams | TLS, validation, authentication, rate limits, CAPTCHA for visitors, CORS, CSP |
| TB2 | Host back end and Escale | Signed host tokens for customers, scoped API keys |
| TB3 | Escale and LLM providers | Redaction, metering and budgets, minimal context, data-processing agreement shown in settings |
| TB4 | Escale's connectors and the host app (API or database) | Base URL allow-list, IP checks, service credential, signed principal assertion, timeouts; for the database, the data policy (row scope, columns, protected tables), SQL built by Escale, separate read and write roles, row locks and `escale.*` session settings for the host's own row-level security; output allow-lists |

### The tool security model

An agent turn is a loop: the model gets the profile's prompt, the conversation and the tools its principal may use; it answers or asks for tool calls; each call goes through the gateway; results come back as untrusted data; the loop ends with an answer, a pending confirmation or the step limit.

**Who is asking.** Every run carries one `Principal`, fixed when it starts: a visitor, a customer (external ID from the host token), a staff member (ID and role) or an API key. The model never sees or chooses it.

**The policy pipeline.** `ToolGateway.callTool(principal, name, arguments)` runs these steps in order; any step can stop the call, and every outcome goes to the audit trail.

| Step | Check | Floor it enforces |
| --- | --- | --- |
| 1. Visibility | The tool is published, enabled, assigned to the profile, open to the principal's audience and role | 2 (visitors only read) |
| 2. Binding | Bound parameters are filled from the principal; a call that sets one itself is refused | 1 (the server decides who) |
| 3. Validation | Arguments match the input schema (Ajv, JSON Schema 2020-12), with bounds on every field | — |
| 4. Limits | Per-tool and per-principal rate limits; the run's step and budget limits | — |
| 5. Procedure | When a procedure is active, the tool must be allowed at its current step and the procedure's rules must hold on the arguments, the customer's attributes and earlier results (US-58) | — (adds restrictions only) |
| 6. Confirmation | The risk level, the tool's setting, the principal and the run's taint decide: run now, ask the requester, ask for a staff approval, ask for a step-up | 3 (people confirm changes) |
| 7. Execution | The connector runs with its credential, the principal assertion and, for writes, an idempotency key | — |
| 8. Ownership | The result's owner field must equal the principal's claim, or the result is discarded | 1 |
| 9. Output | The result is checked against the output schema, reduced to the allow-listed fields, capped at 16 KB and wrapped as untrusted data | — |

**Confirmation matrix.** The default; an administrator can require more on any tool, never less than the floor.

| Risk (MCP annotation) | Visitor | Customer | Support or admin |
| --- | --- | --- | --- |
| `read` (`readOnlyHint`) | Runs | Runs | Runs |
| `write` | Not allowed | Requester confirms (floor) | Requester confirms (floor) |
| `destructive` (`destructiveHint`) | Not allowed | Requester confirms, then a staff member approves | Requester confirms with a step-up under 5 minutes old |

A write tool may be set to run without confirmation only when it is idempotent and reversible (such as subscribing to a stock alert), and only for a run that has read no untrusted content: once a tool result, a document or, for the admin agent, a customer's text has entered the run, every write is confirmed. Changes to tools, procedures, profiles, connectors and security settings are always destructive, and the admin agent cannot make them at all: it saves drafts, which a person publishes on the review screen after the simulations ran (US-33, US-55).

**The action card is the contract.** A pending action stores the tool version and the exact arguments, encrypted. The card the requester sees is rendered by Escale from the tool's confirmation template and those arguments, not from the model's words, and Confirm is an API operation on that action ID. Only the requester can confirm, only staff can approve, nobody approves their own request, and a confirmed action runs once.

**Procedures narrow, never widen.** A procedure (US-58) is the administrator's playbook for one kind of request: when it applies, its steps in plain language, the tools allowed at each step, and rules such as "the order was delivered less than 30 days ago". The steps guide the model; the rules are declarative conditions on the arguments, the customer's attributes and the results of earlier calls in the run, and the gateway evaluates them in step 5, so a refund outside the policy is refused even if the model is convinced otherwise. A procedure can only remove what a tool's policy allows, never add to it.

**The database connector is the strictest tool.** It can read and change the host's own tables, so it carries its own policy on top of the pipeline (US-23). A data policy exposes resources (tables or views) with a scope: `owned` rows are linked to the customer by an ownership path, `public` rows are open to read, `staff` rows to staff only. Protected tables hold the host's critical data (products, prices, stock, payments) and are read-only for every agent, and secret columns are never exposed (security floor 6). From the policy, Escale generates ordinary tools, so visibility, confirmation, audit and procedures apply as to any tool; the model never writes SQL.

| Principal | `owned` resources | `public` resources | `staff` resources | Protected tables |
| --- | --- | --- | --- | --- |
| Visitor | No access | Read | No access | Read, if `public` |
| Customer | Read and change their own rows, allowed columns only, confirmed | Read | No access | Read, if `public` |
| Support or admin | Read every customer's rows; change them by primary key, at most 50 per action, confirmed; delete with step-up | Read | Read; change if the policy allows, confirmed | Read only |

How a call becomes SQL: the arguments are validated against the generated schema; Escale builds the statement from the policy, with identifiers taken only from the stored schema snapshot and quoted, values always bound, and the ownership condition joined in for customers; the transaction sets `escale.customer_id`, `escale.principal_kind`, `escale.staff_id` and `escale.request_id` with `set_config(…, true)`; a write locks the row, checks it still matches the action card, changes it, and returns the new values for the audit trail. Two roles split the access: the read role cannot write anything, and the write role has column-level grants that mirror the policy, so a bug in Escale's SQL builder still meets the database's own privileges. Hosts that already use row-level security can key their policies on the `escale.*` settings.

**What Escale cannot guarantee.** Escale cannot see inside the host app. A host endpoint that returns other customers' data when asked for an order ID is caught by the ownership check only if the tool declares one; the host should also check the principal assertion and its own permissions. The [API guide](../guides/api.md) says so to host developers, and the tool registry refuses to publish a customer tool that has neither a binding nor an ownership check.

### Patterns

Each pattern earns its place by solving a problem in the backlog and passing the abstraction test (a second implementation exists or is planned, a test needs a substitute, an external system is isolated, or a security boundary is enforced).

| Pattern | Where | Why | Abstraction test |
| --- | --- | --- | --- |
| Hexagonal (ports and adapters) | Whole server | Business rules stay independent of PostgreSQL, SMTP, LLMs, files and the host app | Isolates every external system |
| Modular monolith | `core/server/src/app` modules | One process to self-host; clear module borders allow extraction later if one part must scale alone | Architectural choice |
| Facade | `ToolGateway`, `AgentService` | One entry for every tool call (agents, MCP, test bench) and one for every agent turn; handlers stay thin | Security boundary; complex subsystem behind one call |
| Chain of Responsibility | `ToolPolicy` steps, HTTP middleware, `GuardPipeline` | Ordered checks, each able to stop a call, a request or an answer | Security boundary; several steps |
| Strategy | `ToolConnector` (built-in, HTTP, database, client), `LLMProvider`, `ModelRouter` | How a tool runs and which model answers are chosen at run time from configuration | Four connectors and two LLM adapters in the backlog |
| Builder | `SqlBuilder` of the database connector | Statements assembled from the data policy, the schema snapshot and validated arguments; the only code path that produces SQL for the host database | Security boundary: one place to test against injection and scope escapes |
| Interpreter | `RuleEvaluator` for procedure rules | Rules are data written by administrators, evaluated by a small closed set of operators (comparisons, and, or, dates, lists), never as code | Security boundary: no code from configuration runs |
| State | `TicketStatus`, `PendingActionStatus`, `ConversationStatus`, `AgentRunStatus` | Allowed transitions, deadlines and resumption in one place each | Behaviour depends on state |
| Adapter | LLM, HTTP connector, database connector, SMTP, S3, MCP transport | Third-party APIs and protocols behind Escale's own interfaces | Isolates external systems |
| Decorator | `FallbackProvider`, `RedactingProvider`, `MeteringProvider`, `EncryptingFileStorage` | Fallback, redaction, metering with budget caps, and file encryption added without changing adapters | Security boundary; US-14, US-15 |
| Repository | Domain ports, `Pg*` adapters | Persistence stays out of the domain; tests use in-memory fakes | Isolates the database; test substitute |
| Unit of Work | `UnitOfWork` port, `PgUnitOfWork` | A pending action, its tool call, the paused run and the outbox jobs are saved together or not at all | Isolates the database; atomic writes across repositories |
| Observer + Transactional Outbox | `EventPublisher`, `NotificationService`, `WebhookService`, `LiveUpdateService` | Ticket, conversation and action events trigger emails, webhooks and live updates, written in the same transaction, so none is lost | Several reactors per event |
| Command | `Job`, `JobHandler`, `JobRunner` | Resumed agent runs, emails, embeddings, webhooks, deadlines and retention as queued, retried work | Several job types |
| Dependency Injection | `core/server/src/main.ts` composition root (constructor injection, no container library) | Concrete adapters chosen from configuration in one place | Enables test substitutes |

**Left out on purpose:** no agent framework (the loop is about 300 lines of our own, so the security path has no hidden behaviour), no multi-agent orchestration (one profile per audience; handover goes to people), no ORM, no message broker, no event sourcing, no microservices. Each can be added later if measurements demand it.

### Technical choices

**Stack decided on 18 Dec 2026: TypeScript on Node.js, for the Core server as well as the SDK and the Web template.** It replaces the Go server decided on 8 Dec 2026. At 1M requests a month (about 0.4 requests a second on average) Node.js has ample headroom, and one language shares the API types between the server, `@escale/sdk` and the apps and halves the toolchain to maintain. The rebuild of 20 Dec 2026 keeps it: the official MCP SDK and both LLM SDKs are TypeScript-first. The price is npm's supply-chain risk, managed by the rules in [Dependencies and the npm supply chain](#dependencies-and-the-npm-supply-chain). The Go code already written is ported story by story; the OpenAPI contract, the SQL migration and the test scenarios carry over unchanged.

Few dependencies, each well maintained and checked against that section before it is added.

| Concern | Choice | Reason |
| --- | --- | --- |
| Runtime and language | Node.js 26 LTS (supported until April 2029), pinned in `.node-version` and the image; TypeScript 6.0 in `strict` mode with `erasableSyntaxOnly` and `verbatimModuleSyntax`. The server runs its `.ts` files directly with Node's built-in type stripping, so it has no build step; CI runs `tsc --noEmit`. TypeScript 7 (the native compiler) follows once the code generators support it | One language end to end; no transpiler or bundler between the code and what runs on the server |
| HTTP server | Hono on `@hono/node-server`, neither with dependencies of its own; web-standard `Request` and `Response`; SSE through Hono's streaming helper | A small router with no dependency tree, rather than a framework of 15 or more packages |
| API contract | OpenAPI 3.1 written first (every route except `/mcp`, which follows the MCP specification), in `api/openapi.yaml`; `openapi-typescript` generates the types of the server handlers and of `@escale/sdk` from it; the router is built from the contract's operations, and a test fails when an operation has no handler or a route is not in the contract; every request is validated before its handler runs, parameters and JSON bodies with Ajv's JSON Schema 2020-12 engine, compiled once per operation from the same file | One source of truth for server, SDK, validation and docs |
| Request validation | Allow-list on every input: parameters, body fields and query parameter names; a test refuses a contract whose request field has no bound (length, range, item count, closed object) or an unchecked format; failures answer 422 with the invalid fields, never the values; a JSON body holds at most 1 MiB, 10,000 values and 32 levels of nesting, checked by a byte scan before `JSON.parse`, so a hostile body costs about what a valid one does | Server-side validation of every field without a hand-written check per endpoint (US-05) |
| Pagination | Cursor pagination over keyset queries, such as `WHERE (created_at, id) < ($1, $2)`; `cursor` and `limit` (1 to 100, 25 by default) parameters, `items` and `next_cursor` in the answer; the cursor is opaque base64url and checked like any input | Pages stay correct while rows are added, and a deep page costs no more than the first (US-05) |
| Database | PostgreSQL 16+ through `pg` (node-postgres) and Kysely, a typed SQL query builder without an ORM; the table types are generated by `kysely-codegen` from a database built by the migrations, and CI fails when the committed types differ; SQL migrations in `server/migrations/`, shipped in the image and applied at startup in one transaction under an advisory lock by a runner of about 50 lines; each story adds its tables from the data model in [database.md](database.md) to the one migration, edited in place until the first release | Plain SQL, compile-time checked, no ORM; no migration library to trust |
| Knowledge search | PostgreSQL full-text search plus `pgvector` (HNSW index), filtered by collection and language | No separate search service |
| Live updates | Server-Sent Events; fan-out across instances with PostgreSQL `LISTEN/NOTIFY` on one dedicated `pg` connection per instance | Works behind any proxy; no Redis needed |
| Background jobs | PostgreSQL table claimed with `FOR UPDATE SKIP LOCKED` and leased for the job's timeout plus a minute; it is also the transactional outbox, since `enqueue` writes in the caller's transaction. Each claim counts an attempt and fences the outcome, so a late instance cannot overwrite a newer try. A failed try waits 30 s, doubling up to 1 h; after 8 tries by default the job is kept as failed; a finished job is deleted. Payloads hold IDs only; delivery is at least once, so handlers are idempotent. Written in-house rather than with a queue library, because the outbox needs the caller's transaction | Survives restarts; no extra service (US-06) |
| LLM access | Tool calling through each API's native format, with the registry's JSON Schemas translated by the adapter. Official `openai` TypeScript SDK with a configurable base URL (OpenAI, DeepInfra, Sail Research, local), using the Responses API or Chat Completions per provider; official `@anthropic-ai/sdk`, also with a configurable base URL, for providers that serve the Messages API | Official clients; one adapter per API family covers every provider of that family |
| Agent runtime | A loop of our own in `core/server/src/app/agents/`: one model call per step, tool calls through `ToolGateway`, at most 8 steps and the profile's token budget per turn; independent reads may run in parallel, writes one at a time; every step persisted (`agent_runs`, `tool_calls`), so a run paused for a confirmation resumes on any instance from the database. No agent framework | The security path stays small, readable and fully tested; nothing calls a tool behind the gateway (US-28) |
| Tool gateway | `ToolGateway` facade over the policy pipeline (Chain of Responsibility of `ToolPolicy` steps) and the connectors (Strategy: built-in, HTTP, database, client); tool definitions in MCP's format, with annotations derived from the risk level | One place for security, used by the agents, the MCP endpoint and the test bench (US-16 to US-20) |
| MCP endpoint | Official `@modelcontextprotocol/server` (v2 line, MCP specification 2026-07-28, stateless Streamable HTTP) through its web-standard transport, mounted in Hono at `/mcp`; `tools/list` answers per principal with `cacheScope: private`; a confirmation is returned as an `input_required` result. No Hono adapter package, since `@modelcontextprotocol/hono` still requires Hono 4 | Outside MCP clients reach the same guarded tools (US-22) |
| HTTP connector | `undici` (no dependencies of its own) with a connection hook that checks every resolved IP against the connector's allow-list and refuses private ranges unless the connector allows them; no cross-origin redirects; 10 s timeout, 1 MB response cap; request built from declared JSON Pointer mappings; principal assertion as a 60 s HS256 JWT (`jose`) with a key per connector | Server-side request forgery and data exfiltration closed at the socket, not by string checks (US-17) |
| Database connector | `pg`, one pool per role (read, write) per connector; host PostgreSQL only in v1; schema introspected from the system catalogs and stored as a snapshot with each policy version; `SqlBuilder` produces every statement from the data policy (no SQL from the model); reads in `BEGIN READ ONLY`, writes in a transaction with `SELECT … FOR UPDATE`; `statement_timeout` 3 s, 100 rows per read, 50 rows per write; `escale.*` session settings for the host's row-level security; saved read-only queries for joins and reports | Data without an API is reachable for reads and writes, with the row scope, column lists and protected tables enforced by Escale and mirrored by database grants (US-23, US-65) |
| Email | SMTP with `nodemailer` (no dependencies of its own), from a no-reply address, for notifications (US-44) and the `send_email` tool (US-62). Escale reads no mailbox in v1: a mailing module that connects an agent to a mailbox (IMAP or a provider's inbound webhook) is planned after v1, as a separate module behind a `MailboxReader` port | No vendor lock-in; no inbound mail surface to secure in v1 |
| Crypto | Everything from `node:crypto`, with no package: Argon2id with `crypto.argon2` (built in since Node.js 24.7; 19 MiB, 2 passes, at most 4 hashes at once), AES-256-GCM with keys derived by HKDF-SHA256, `timingSafeEqual` for comparisons | Proven primitives only; no native add-on, so no dependency needs a build script |
| Staff sign-in | Access tokens are HS256 JWTs (`jose`, no dependencies of its own), valid 15 minutes, signed with a key derived from the master key by HKDF-SHA256; the token carries `auth_time`, the time of the last proof of identity, which step-up checks (US-09, US-20); refresh tokens are 32 random bytes, stored as SHA-256 hashes, valid 7 days, replaced at each use within a sign-in of at most 30 days, and a replaced token used again revokes its whole sign-in. Each request checks that the account is active and its sign-in live, and reads the role then. Every operation declares its `security` in the contract and the router refuses to start on one that does not | No cookies; signing out, a password change, a role change or a deactivation applies at once; no operation is public by omission (US-08) |
| Stored secrets | Sealed by the `SecretBox` with a master key from the environment, each in a `bytea` column of its own named `*_encrypted`; the sealed value names its key, and after a key rotation the startup re-encrypts these columns, found by their name | Only ciphertext in the database and its backups (US-02); rotation needs no tool beyond a restart |
| File storage | Local disk, or S3-compatible storage through `aws4fetch` (request signing over `fetch`, no dependencies) rather than the AWS SDK; files encrypted before they leave the server | A few hundred lines instead of a large SDK tree (US-38) |
| Web template | A separate pnpm package per app (`template/customer`, `template/admin`, `template/widget`) and its own image `escale-web` (static files behind a small web server, configured with the Core's URL at start); TypeScript, Preact and Vite; translations in JSON; shared components for the chat, the streaming renderer and the action card; imports `@escale/sdk` only | Small bundle (React-style API in about 4 KB); replaceable without touching the Core (US-48 to US-51) |
| Logs | A small JSON logger in `core/server/src/logging/` writing one line per event to stdout, with the request ID carried by `AsyncLocalStorage` | Structured logs without a logging library (US-04) |
| Tests | `node:test`, the runner built into Node.js; integration tests against a real PostgreSQL 18 with pgvector (the Docker Compose service locally, a service container in CI), one disposable database per test file; a cross-principal suite that runs every built-in tool and a sample host's tools as customer A against customer B's data; Playwright for the Web template, from a separate origin | Real database in tests, no test framework to install; end-to-end checks of key flows |
| Package manager | pnpm 12, pinned with its hash in `packageManager`; settings in `pnpm-workspace.yaml` (see the supply-chain section) | Install-time protections that npm lacks: blocked build scripts, release-age delay, trust policy |
| Container | Multi-stage build: dependencies installed from the lockfile with scripts blocked, then the server copied with production dependencies only into a minimal Node.js 26 image (`escale-core`, no user interface) run as a non-root user on a read-only file system, with the Node.js permission model on; the Web template in its own image (`escale-web`); Docker Compose runs both with PostgreSQL and pgvector | Small attack surface; one command to install. The image size is measured in US-01 (expected around 150 MB, against about 19 MB for a Go binary) |

```
escale/
  package.json          workspace root: scripts only, no runtime dependencies
  pnpm-workspace.yaml   workspace and supply-chain settings
  pnpm-lock.yaml        lockfile, installed with --frozen-lockfile everywhere
  .node-version         Node.js version for developers and CI
  api/openapi.yaml      API contract, read at startup for the request validation
  core/                 ESCALE CORE: no user interface
  core/server/          @escale/server (private): run directly from its .ts files; image escale-core
    src/main.ts         composition root
    src/cli.ts          operator commands (setup-link)
    src/domain/         entities, value objects, ports (interfaces)
    src/app/            services, one folder per module
    src/app/agents/     agent runtime, profiles, conversations, resolution
    src/app/tools/      ToolGateway, policy steps, registry, pending actions, procedures and their rule evaluator, built-in tools (support, admin, send_email)
    src/app/insights/   resolution reports, topics, knowledge suggestions
    src/app/jobs/       job runner: handlers by kind, retries with backoff
    src/rest/           router built from the contract, handlers, middleware, SSE
    src/mcp/            MCP endpoint over ToolGateway
    src/infra/postgres/ repositories, job queue and outbox, search, notify; db.d.ts holds the types kysely-codegen generates
    src/infra/llm/      OpenAI-compatible and Anthropic-compatible adapters, decorators
    src/infra/crypto/   SecretBox (AES-256-GCM), PasswordHasher (Argon2id, bounded in number at once), AccessTokens (HS256 JWT)
    src/infra/clock/    the system clock behind the Clock port
    src/infra/connectors/ HTTP connector (undici, egress guard, principal assertion), database connector (data policy, SqlBuilder, schema snapshot, read and write pools)
    src/infra/email/  src/infra/files/
    src/config/         configuration from the environment, validated at boot
    src/logging/        structured JSON logs, request IDs
    migrations/         SQL migrations, applied at startup
    test/               node:test suites; architecture.test.ts enforces the layer rules on every import; helpers for disposable databases (pgtest), a clock tests move (fakeclock), a fake host app for connector tests (fakehost) and the cross-principal suite
  deploy/postgres/      database initialization for Docker Compose
  core/sdk/             @escale/sdk: generated types, chat client, client-tool handlers; no runtime dependencies; published to npm
  template/             ESCALE WEB TEMPLATE: imports @escale/sdk only; image escale-web
    customer/           customer app: chat first, then tickets
    admin/              admin app: admin agent chat and review screens
    widget/             chat widget (script tag and iframe)
    shared/             chat, streaming renderer, action card, theme
  docs/                 README.md (index of the documentation)
    guides/             operations.md, api.md
    references/         backlog.md, architecture.md, database.md
    diagrams/           PlantUML sources (*.puml)
    images/             PNG renders of the diagrams
```

The architecture test keeps the hexagon honest: `src/domain/` imports nothing from `app/`, `rest/` or `infra/` and no npm package, `src/app/` imports no adapter, and only `src/infra/` and `src/rest/` import the third-party packages they wrap. A package therefore reaches the business rules only through a port. A second rule keeps the products apart: nothing under `template/` imports anything but `@escale/sdk`, and nothing under `core/` imports from `template/`. A third keeps the gateway honest: only `src/app/tools/` imports the connectors, so no service can reach the host app around the policy pipeline.

### Dependencies and the npm supply chain

npm is the largest package registry and the most attacked one: in 2025 and 2026, phished maintainer accounts published malicious versions of popular packages, and self-spreading malware ran from install scripts to steal tokens and publish itself further. A Node.js server inherits this risk by default. Escale reduces it in four layers: fewer packages, no code at install, no fresh or downgraded versions, and a smaller blast radius if one gets through.

**What the server depends on.** Checked on 20 Dec 2026 by installing the server's 13 direct runtime packages with scripts disabled: 40 packages in all, none with an install script and none with a native add-on. Eight of the 13 declare no dependencies of their own (`hono`, `@hono/node-server`, `kysely`, `jose`, `nodemailer`, `aws4fetch`, `openai`, `undici`); `pg` brings 15 of the 40, and the MCP server SDK 4 (its core, `zod` and the OpenTelemetry API). Dropping inbound email removed `imapflow` and its 23 packages. The development tools (TypeScript, Vite, Preact, Playwright, `openapi-typescript`, `kysely-codegen`) add 83 packages, also without install scripts; Playwright's browsers are downloaded by an explicit command, not at install.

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

**What these layers do not cover.** The permission model is a seat belt, not a sandbox: Node.js trusts the code it runs, network access is all or nothing, and a malicious package inside the process can read the master key from memory. Network egress can be narrowed further by the operator (a firewall allowing only the database, SMTP, the LLM providers and the host); the documentation says so, but Escale cannot enforce it. The real defence is that a bad version is not installed in the first place, which is why the install-time rules are strict and the dependency list short.

```yaml
# pnpm-workspace.yaml
packages:
  - core/*
  - template/*
minimumReleaseAge: 10080        # 7 days
trustPolicy: no-downgrade
blockExoticSubdeps: true
strictDepBuilds: true
allowBuilds: {}                 # no dependency runs scripts
```

### Class diagram

The UML class diagram reads left to right like the architecture: clients (the Web template next to a host app's pages, all on the SDK, the host's back end and outside MCP clients), composition root, presentation, application, domain (model and ports), then the infrastructure adapters, which sit right of the ports they implement. Every pattern is a stereotype; colours mark the layers, sensitive data stores and trust boundaries (legend at the bottom right). Arrows from services to ports are left out because each dependency is the type of a field. Source: [diagrams/class-diagram.puml](../diagrams/class-diagram.puml).

![Escale class diagram: clients, layers, ports, adapters and trust boundaries](../images/class-diagram.png)

### Critical flow: a customer action with confirmation

The flow that crosses the most trust boundaries, in order:

1. **Sign-in (TB2):** the host app's back end signs a short-lived token; Escale checks it and returns its own access and refresh tokens. The customer principal, with its external ID, is fixed for every run that follows.
2. **Message (TB1):** middleware adds a request ID, applies rate limits, authenticates and validates; the input guard runs; the message is saved and the run starts.
3. **Read (TB3, TB4):** the model asks for `get_order` with an order number. The gateway checks visibility, fills `customer_id` from the principal, validates and calls the host API with the principal assertion; the ownership check confirms the order is the customer's; the output allow-list keeps the status, items and address, and the result goes back as untrusted data. The run is now tainted.
4. **Proposed change:** the model asks for `update_delivery_address`. The gateway sees a write tool and stores a pending action with the exact arguments in one transaction with the paused run; the client receives the action card, rendered by Escale.
5. **Confirmation (TB1):** the customer presses Confirm; the API checks that the action is theirs, unexpired and unused, marks it confirmed and queues the resumption.
6. **Execution (TB4):** a job on any instance resumes the run; the gateway executes the action once, with an idempotency key; the audit trail records it; the model reports the outcome, streamed sentence by sentence, each checked by the output guard and labelled as AI.
7. **Resolution:** the agent calls `mark_resolved`; the customer answers Yes and the conversation closes. Without an answer, it closes after 24 hours.

### Traceability

Every story maps to the classes that implement it, and every class serves at least one story.

| Module | Main classes | Stories |
| --- | --- | --- |
| Platform | `Main`, `Config`, `Router`, `Middleware`, `HealthHandler`, PostgreSQL repositories and `Migrations`, `UnitOfWork`, `PgUnitOfWork`, `SecretBox`, `AESGCMSecretBox`, `SecretReencryption`, `JobQueue`, `JobStore`, `PgJobQueue`, `JobRunner`, `JobHandler`, `Clock`, `SystemClock`, `CaptchaVerifier`, `SiteverifyCaptcha` | US-01 to US-07, US-57 |
| Identity | `AuthService`, `StaffService`, `CustomerIdentityService`, `AuthHandler`, `StaffHandler`, `StaffUser`, `Principal`, `Role`, `Customer` and its attributes, `AccessTokens`, `HMACAccessTokens`, `APIKey`, `PasswordHasher`, `Argon2idHasher`, `HostTokenVerifier`, `JWTHostTokenVerifier` | US-08 to US-12, US-59 |
| LLM access | `ModelRouter`, `LLMProvider`, `OpenAICompatibleProvider`, `AnthropicCompatibleProvider`, `FallbackProvider`, `RedactingProvider`, `MeteringProvider` | US-13 to US-15 |
| Tools | `ToolGateway`, `ToolPolicy` and its steps, `ToolService`, `ToolHandler`, `ToolDefinition`, `ToolRepository`, `ToolConnector`, `BuiltinConnector`, `ClientConnector`, `HttpConnector`, `EgressGuard`, `DatabaseConnector`, `DataPolicy`, `SqlBuilder`, `SchemaIntrospector`, `PrincipalAssertions`, `JwtPrincipalAssertions`, `ActionService`, `ActionHandler`, `PendingAction`, `McpHandler`, `AuditService`, `AuditEntry` | US-16 to US-24, US-64, US-65 |
| Procedures | `ProcedureService`, `Procedure`, `ProcedurePolicy`, `RuleEvaluator` | US-58 |
| Knowledge | `KnowledgeService`, `KnowledgeHandler`, `KnowledgeDocument`, `SearchIndex`, `PgSearchIndex` | US-25, US-26, US-60 |
| Agents and chat | `AgentService`, `AgentRunner`, `ContextBuilder`, `GuardPipeline`, `AgentProfileService`, `AgentProfile`, `AgentRun`, `ConversationService`, `ConversationHandler`, `Conversation`, `Message`, `BuiltinSupportTools`, `BuiltinAdminTools`, `SimulationService` | US-27 to US-34, US-55, US-63 |
| Tickets | `TicketService`, `TicketHandler`, `Ticket`, `TicketMessage`, `AuthorKind`, `TicketStatus`, `PgTicketRepository`, `HandoverService`, `OverdueService` | US-35 to US-37, US-39 to US-43 |
| Files | `AttachmentService`, `Attachment`, `FileStorage`, `LocalFileStorage`, `S3FileStorage`, `EncryptingFileStorage`, `MalwareScanner`, `ClamAVScanner` | US-38 |
| Events, email and webhooks | `DomainEvent`, `EventPublisher`, `PgOutboxPublisher`, `NotificationService`, `EmailSender`, `SMTPEmailSender`, `DNSResolver`, `RealtimeBroker`, `PgNotifyBroker`, `EventStreamHandler`, `LiveUpdateService`, `WebhookService` | US-30 (live updates), US-44, US-45, US-52, US-62 |
| Administration and insights | `AdminHandler`, `SettingsService`, `ReportService`, `InsightService`, `Rating` | US-56, US-60, US-61 |
| Privacy | `PrivacyService`, `PrivacyHandler`, `RetentionService` | US-53, US-54 |
| SDK (Core) | `@escale/sdk`: typed calls, chat client, client-tool handlers | US-47, US-64 |
| Escale Web template | customer app, admin app, widget, theme | US-48 to US-51, and the screens of US-20, US-30, US-37, US-39, US-40, US-55 |

## Feasibility

**Status: checked again for the rebuild on 20 Dec 2026, no blocker.** The stack was checked on 8 and 18 Dec 2026; the agent and tool layer was checked on 20 Dec 2026. Nothing prevents the design; one package choice changed (no Hono adapter for MCP), and the findings below become implementation rules.

| Check | Finding | Effect on the conception |
| --- | --- | --- |
| MCP version | Checked on 20 Dec 2026: the latest stable MCP specification is [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog.md). It removes protocol sessions and the initialize handshake, so every request is self-contained, and replaces server-initiated requests such as elicitation with [multi round-trip requests](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr.md): the server answers `input_required` and the client retries with the input. `tools/list` results carry a cache scope | Holds, and fits: Escale's instances are stateless, and a pending action maps onto `input_required`. Rule: the confirmation itself goes through Escale's API, never through the MCP client's answer, because the client is not the person who must confirm |
| MCP trust | The [specification](https://modelcontextprotocol.io/specification/draft/index.md) treats tool annotations as untrusted unless they come from a trusted server, and asks hosts to obtain explicit user consent before invoking tools | Holds: Escale is the server that owns the definitions, so its annotations are authoritative; consent is the action card (US-20) |
| MCP SDK | `@modelcontextprotocol/server` 2.x (2.0.0 published on 27 Jul 2026) supports protocol 2026-07-28 and ships a web-standard Streamable HTTP transport; it depends on its core, `zod` and the OpenTelemetry API, with no install script. Its Hono adapter, `@modelcontextprotocol/hono` 2.0.2, requires Hono 4 while Escale uses Hono 5. The latest server release, 2.6.0, was published on 17 Dec 2026, so the 7-day release age installs 2.5.0 until 24 Dec | **Changed.** No adapter package: the endpoint passes Hono's raw `Request` to the web-standard transport. Pinned to the newest version older than 7 days |
| Agent security practice | The [OWASP Top 10 for LLM applications (2026)](https://genai.owasp.org/llm2026/llm032026-excessive-agency/) ranks excessive agency third and traces it to excessive functionality, permissions and autonomy; input and output sanitization are not root controls for it. [OWASP's earlier guidance](https://owasp.org/www-project-top-10-for-large-language-model-applications/2_0_vulns/LLM06_ExcessiveAgency.html) asks for authorization in downstream systems rather than letting the model decide whether an action is allowed | Holds; it is the design. Functionality: only assigned tools are visible. Permissions: bindings, ownership checks, read-only SQL roles, per-connector credentials. Autonomy: confirmations and approvals. The guards of US-29 are a second line, not the control |
| Database privileges | Checked on 20 Dec 2026: PostgreSQL grants privileges per column as well as per table, and [row security policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) restrict per user which rows normal queries return or data-changing commands touch; a policy can compare a row with a setting read by `current_setting`, set per transaction with `SET LOCAL` or `set_config(…, true)`. PostgreSQL 19 was released on 19 Nov 2026; supported versions are 15 to 19 | Holds. Rules: the write role gets column-level grants that mirror the policy; the `escale.*` settings are set per transaction, never per session, since pooled connections are reused; the connector supports the PostgreSQL versions the project supports |
| HTTP egress | `undici` 8.14 has no dependencies and exposes a connection hook where the resolved address can be checked before the socket opens | Holds. Rule: IP checks at connect time, after DNS resolution, so a hostname that resolves to a private address is refused; redirects are not followed across origins |
| LLM tool calling | OpenAI recommends the Responses API and notes that [tool calling with reasoning models is limited on Chat Completions](https://developers.openai.com/api/docs/guides/migrate-to-responses?site_locale=en); Anthropic's [OpenAI SDK compatibility](https://platform.claude.com/docs/en/api/openai-sdk) ignores `strict` on tool definitions | Holds. Rules: the Responses API by default for OpenAI-compatible providers, the Messages API through the Anthropic adapter; the capability test checks tool calling before a model can serve agent turns (US-13, US-14) |
| Runtime | Checked on 18 Dec 2026: [Node.js 26 entered LTS on 28 Oct 2026](https://www.linuxcompatible.org/story/nodejs-26130-lithium-reaches-lts-support-through-april-2029/) and is supported until April 2029; it is the last line of the twice-yearly schedule, and from Node.js 27 [every yearly release becomes LTS](https://nodejs.org/blog/announcements/evolving-the-nodejs-release-schedule). [Type stripping is stable](https://nodejs.org/api/typescript.html) since Node.js 24.12 and 25.2: Node runs `.ts` files that use only erasable syntax, ignores `tsconfig.json` and refuses TypeScript inside `node_modules` | Holds. Rules: Node.js 26 in `.node-version` and the image; `erasableSyntaxOnly` in `tsconfig.json`, so enums, namespaces and parameter properties are refused at type check; relative imports name the `.ts` file |
| TypeScript version | TypeScript 7.1 (the native compiler) is the latest release, but its package has no JavaScript API, and `openapi-typescript` 7.13 requires TypeScript 5 or later through that API (peer range `^5.x`) | **Changed.** TypeScript pinned to 6.0, the last JavaScript-based compiler; moving to 7 is reviewed once the code generators support it |
| OpenAPI 3.1 types and validation | `openapi-typescript` 7.13 generates types from OpenAPI 3.1; [Ajv](https://ajv.js.org/json-schema.html) validates JSON Schema 2020-12, the dialect of OpenAPI 3.1, through its `ajv/dist/2020` build | Holds. Rules: keep the spec to common 3.1 features; pin the generator; validation schemas compiled once per operation at startup |
| Password hashing | Node.js 24.7 added [`crypto.argon2`](https://nodejs.org/en/blog/release/v24.7.0) with the Argon2id variant | Holds, and removes the only package that needed a native build: Argon2id comes from `node:crypto` |
| npm supply chain | Checked on 18 Dec 2026: the 13 direct runtime packages install as 40 packages (20 Dec 2026, with the MCP server SDK and `undici`, without `imapflow`), none with an install script or a native add-on; the development tools add 83 more, none with an install script. [pnpm 11 made its protections default](https://pnpm.io/blog/releases/11.0) (`minimumReleaseAge` of one day, `blockExoticSubdeps`, `strictDepBuilds`, and `allowBuilds` in place of `onlyBuiltDependencies`); [`trustPolicy: no-downgrade`](https://pnpm.io/supply-chain-security) fails an install when a package's trust level drops; [pnpm 12](https://pnpm.io/blog/releases/12.0), a rewrite in Rust, keeps pnpm 11's settings and lockfile and reports unknown settings. The [Node.js permission model](https://nodejs.org/api/permissions.html) is stable, but Node.js still trusts the code it runs | Holds. Rules in [Dependencies and the npm supply chain](#dependencies-and-the-npm-supply-chain): pnpm 12, release age raised to 7 days, trust policy on, no build scripts, frozen lockfile, permission model as defence in depth only |
| Vector search | The conception cited [pgvector 0.8.2](https://pgxn.org/dist/vector/CHANGELOG.html) (Feb 2026); the latest 0.8 release is 0.8.7, and [1.0.0](https://github.com/pgvector/pgvector/blob/master/CHANGELOG.md) (8 Dec 2026) enables iterative index scans by default. [Iterative index scans](https://www.postgresql.org/about/news/pgvector-080-released-2952/) keep filtered searches (by language) from returning too few results | Holds. Rule: enable `hnsw.iterative_scan`; at knowledge-base scale (thousands of chunks) exact search is also acceptable. Docker Compose and the tests pin 0.8.7 on PostgreSQL 18; moving to 1.0 is reviewed with US-26 |
| Extension privileges | pgvector is not a trusted extension: only a superuser can create it (checked on 10 Dec 2026) | Holds. Rule: a superuser creates it once at install (`deploy/postgres/initdb` does it for Docker Compose; the README tells operators of their own PostgreSQL), and Escale's role stays without superuser rights (US-03). Migration 0001 then only checks it is there |
| Typed SQL with vectors | Kysely has no `vector` type: vector values are passed as text (`'[0.1,0.2,…]'::vector`) through its `sql` template, and `kysely-codegen` maps unknown column types to `unknown` | Holds. Rule: the few vector queries in `PgSearchIndex` are written by hand with the `sql` template and a typed result; embeddings are inserted one row per chunk |
| Live updates across instances | PostgreSQL [`NOTIFY` payloads must stay under 8000 bytes](https://postgresql.org/docs/18/sql-notify.html) and only reach listeners on the same database | Holds. Rule: notifications carry IDs only; each instance keeps one dedicated listening connection |
| AI Act | Article 50 transparency obligations [apply since 2 August 2026](https://www.goodwinlaw.com/en/insights/publications/2026/08/alerts-technology-dpc-eu-ai-act-transparency-obligations-now-in-force), and the Digital Omnibus left them in place | Holds: the AI label of every agent (US-30) covers disclosure. Added rule: every AI-written message is also marked in machine-readable form (`author.kind = ai_agent` in the API, a data attribute in HTML, a header in emails). Legal confirmation advised |
| Front-end budget | Preact's core is [about 3 to 4 kB gzipped](https://www.syncfusion.com/blogs/post/preact-vs-react.aspx) | Holds: the 150 KB budget (US-48) leaves ample room |
| Email delivery | [Gmail and Yahoo require SPF or DKIM on every sender, and DMARC for senders in volume](https://gauravtiwari.org/docs/core-support/guides/make-ticket-replies-land-in-the-inbox/) | Holds. Proposal for the maintainer: raise US-45 (email setup check) from Should to Must, since lost replies break the reliability criterion |

**Still to measure, not to research:** the 1 GB memory target and the 1M requests a month load test are verified by the install and load tests in CI (US-57), not by documents.
