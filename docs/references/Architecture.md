# Escale – Architecture

## Informations

![Class diagram](../images/class-diagram.png)

### Languages

| Language | Where |
|---|---|
| TypeScript | Core server, SDK and Web template |
| SQL | Database migrations, search queries and saved read-only queries of the database connector |
| YAML | API contract (`api/openapi.yaml`), workspace and Docker Compose configuration |
| HTML and CSS | Web template |
| PlantUML | Diagrams |

### Users

| User | Who | What they can do |
|---|---|---|
| Visitor | Someone using the host app without signing in | Chat with the visitor agent, which only reads public information; leave a message for support |
| Customer | A signed-in user of the host app | Chat with the customer agent, which acts on their own data only; confirm the actions it proposes; follow tickets |
| Support staff (`support`) | A member of the host's support team | Take over conversations, answer tickets, approve customers' risky actions |
| Administrator (`admin`) | Whoever runs the host app and its support | Manage tools, agent profiles, procedures, knowledge, staff and settings, with the admin agent and the review screens |
| Host developer | Whoever integrates Escale into the host app | Connect the host's API or database to the tools; integrate the Core through the API, webhooks and SDK |
| Operator | Whoever installs and maintains the server | Install, configure, upgrade, back up, restrict network access |

## Interactions

### Actors

![Architecture](../images/architecture.png)

| Actor | Kind | Direction | Communication |
|---|---|---|---|
| Web template | Internal | Calls us | `@escale/sdk` only: REST API `/v1` and Server-Sent Events (SSE), with bearer tokens |
| Host app pages | Third party | Calls us | `@escale/sdk`, or the REST API and SSE directly |
| Host app back end | Third party | Both | Signs the customer's host token; calls the REST API with a scoped API key; receives signed webhooks |
| Outside MCP clients | Third party | Calls us | MCP over stateless Streamable HTTP at `/mcp`, with a staff token or an API key with the `mcp:tools` scope |
| Host app API | Third party | Called by us | HTTP connector, with a service credential and a signed principal assertion |
| Host app database | Third party | Called by us | Database connector to PostgreSQL, with separate read and write roles |
| LLM providers | Third party | Called by us | OpenAI-compatible (Responses API or Chat Completions) or Anthropic-compatible (Messages API) |
| Escale database | Internal | Called by us | PostgreSQL with pgvector; also carries the job queue and `LISTEN/NOTIFY` between instances |
| Email service | Third party | Called by us | Outbound email from a no-reply address, over SMTP or a signed HTTP request; Escale reads no mailbox |
| Analytics (optional) | Third party | Called by the browser | Page views and events of the customer app and the widget, without personal data |
| File storage | Internal / Third party | Called by us | Local disk or S3-compatible storage |
| CAPTCHA provider (optional) | Third party | Called by us | Token verification for visitors |
| ClamAV (optional) | Third party | Called by us | Malware scan of uploaded files |

### Security

| Boundary | Between | Main controls |
|---|---|---|
| TB1 | Internet and Escale's API, MCP endpoint and streams | TLS, validation, authentication, rate limits, CAPTCHA for visitors, CORS, CSP |
| TB2 | Host back end and Escale | Signed host tokens for customers, scoped API keys |
| TB3 | LLM providers and Escale | Redaction, metering and budgets, minimal context, data-processing agreement shown in settings |
| TB4 | Host app (API or database) and Escale's connectors | Base URL allow-list, IP checks, service credential, signed principal assertion, timeouts, output allow-lists; for the database, the data policy, SQL built by Escale, separate read and write roles, row locks and `escale.*` session settings |

### Modules

#### Class

| Module | Role | Main classes |
|---|---|---|
| Platform | Configuration, routing, persistence, jobs, health, secrets, rate limits | `createApplication`, `Config`, `EnvironmentSettings`, `createRouter`, `Contract`, `UnitOfWork`, `SecretBox`, `reencryptSecrets`, `RateLimiter`, `JobQueue`, `JobStore`, `JobRunner`, `JobHandler`, `Clock` |
| Identity | Staff, customers, visitors, sessions, API keys | `AuthService`, `StaffService`, `CustomerIdentityService`, `Principal`, `Role`, `AccessTokens`, `PasswordHasher`, `HostTokenVerifier`, `CaptchaVerifier` |
| LLM access | Provider choice, fallback, redaction, budgets | `ModelRouter`, `LLMProvider` (`ChatModel`, `StructuredModel`, `EmbeddingModel`), `OpenAICompatibleProvider`, `AnthropicCompatibleProvider`, `FallbackProvider`, `RedactingProvider`, `MeteringProvider` |
| Tools | Registry, policy pipeline, connectors, confirmations, audit, MCP | `ToolGateway`, `ToolPolicy`, `ProcedurePolicy`, `RuleEvaluator`, `ToolService`, `DataPolicyService`, `ToolDefinition`, `ToolConnector`, `BuiltinConnector` (`support-tools.ts`, `admin-tools.ts`, `draft-tools.ts`), `HttpConnector`, `EgressGuard`, `DatabaseConnector`, `DataPolicy`, `SqlBuilder`, `SchemaIntrospector`, `PrincipalAssertions`, `ActionService`, `ActionDecisionService`, `PendingAction`, `McpEndpoint`, `AuditService`, `AuditLog` |
| Procedures | Playbooks and their choice for a request | `RequestClassifier`, `Procedure`; they are versioned with their agent profile |
| Knowledge | Collections, documents, search, suggestions | `KnowledgeService`, `SuggestionService`, `KnowledgeDocument`, `SearchIndex`, `PgSearchIndex` |
| Agents and chat | Agent loop, profiles, guards, conversations, simulations | `AgentService`, `AgentRunner`, `ContextBuilder`, `OutputGuard`, `TicketAgentService`, `AgentProfileService`, `AgentProfile`, `ConversationService`, `Conversation`, `SimulationService` |
| Tickets | Lifecycle, handover, inbox, deadlines, overdue alerts | `TicketService`, `Ticket`, `TicketStatus`, `AuthorKind`, `HandoverService`, `TicketDeadlineService` |
| Files | Uploads, encryption, malware scan | `AttachmentService`, `Attachment`, `FileStorage`, `LocalFileStorage`, `S3FileStorage`, `EncryptingFileStorage`, `MalwareScanner` |
| Events, email and webhooks | Reactions to domain events, live updates | `DomainEvent`, `EventPublisher`, `PgOutboxPublisher`, `NotificationService`, `EmailSender`, `SmtpEmailSender`, `HttpEmailSender`, `EmailDnsChecker`, `RealtimeBroker`, `LiveUpdateService`, `WebhookService`, `WebhookSender` |
| Administration and insights | Settings, reports, topics | `SettingsService`, `SettingsReader`, `ReportService`, `InsightService` |
| Privacy | Export, erasure, retention | `PrivacyService`, `RetentionService` |
| SDK | Typed calls, chat client, client-tool handlers | `EscaleClient`, `Chat` |
| Web template | Customer app, admin app, widget, theme | In its own repository, [escale-web-template](https://github.com/axeldegouyon/escale-web-template) |

### Packages

| Package | Use |
|---|---|
| Node.js | Runs the server from its TypeScript files; also provides cryptography (`node:crypto`) and the test runner (`node:test`) |
| `hono`, `@hono/node-server` | Router on web-standard `Request` and `Response`, SSE streaming |
| `ajv`, `ajv-formats` | JSON Schema validation of requests and tool arguments, compiled once per operation |
| `pg`, `kysely` | PostgreSQL driver and typed SQL query builder, without an ORM |
| `openai`, `@anthropic-ai/sdk` | Official LLM clients with a configurable base URL, one adapter per API family |
| `@modelcontextprotocol/server` | MCP endpoint, mounted in Hono through its web-standard transport |
| `undici` | HTTP client of the HTTP connector and the webhooks, with a connection hook for the IP checks |
| `jose` | Access tokens, host tokens and principal assertions |
| `nodemailer` | Email over SMTP |
| `yaml` | Reads the API contract at startup |
| `aws4fetch` | S3 request signing over `fetch` |
| `react`, `react-dom`, `marked`, `vite` | Static single-page apps of the Web template; `marked` parses the Markdown, which React then renders without any HTML |
| `openapi-typescript`, `kysely-codegen` | API types from the contract, table types from the migrated database |
| `typescript` | Type check of every package in CI (`tsc --noEmit`) |
| `playwright`, `@axe-core/playwright` | End-to-end and accessibility tests of the Web template, from a separate origin |
| `prettier`, `eslint`, `typedoc` | Format, code rules, site of the documentation |
| `npm` | Workspace and install-time protections (`.npmrc`, checked by `scripts/check-supply-chain.ts`) |

### Patterns

| Pattern | Where | Why |
|---|---|---|
| Hexagonal (ports and adapters) | `core/server/src` | Business rules stay independent of PostgreSQL, the email service, LLMs, files and the host app |
| Modular monolith | `core/server/src/app` | One process to self-host, with clear module borders |
| Facade | `ToolGateway`, `AgentService` | One entry for every tool call and one for every agent turn |
| Chain of Responsibility | `ToolPolicy`, middleware of `createRouter`, output guards | Ordered checks, each able to stop a call, a request or an answer |
| Strategy | `ToolConnector`, `LLMProvider`, `ModelRouter`, `EmailSender`, `FileStorage`; `Analytics` in the Web template | How a tool runs, which model answers and which service sends the emails are chosen from the configuration |
| Factory | `createEmailSender`, `createFileStorage`, `llmProviderFactory` | The one place that knows every adapter of a port: a new one is a class and a line there |
| Builder | `SqlBuilder` | The only code path that builds SQL from a data policy for the host database, so there is one place to test against injection and scope escapes |
| Interpreter | `RuleEvaluator` | Procedure rules are data evaluated by a closed set of operators, never code |
| State | `TicketStatus`, `PendingActionStatus`, `ConversationStatus`, `AgentRunStatus` | Allowed transitions, deadlines and resumption in one place each |
| Adapter | `core/server/src/infra`, `core/server/src/mcp` | Third-party APIs and protocols behind Escale's own interfaces |
| Decorator | `FallbackProvider`, `RedactingProvider`, `MeteringProvider`, `EncryptingFileStorage`, `EnvironmentSettings` | Fallback, redaction, metering, file encryption and settings fixed by the environment, without changing the adapters |
| Repository | `core/server/src/domain` (interfaces), `core/server/src/infra/postgres` | Persistence stays out of the domain; tests use in-memory fakes |
| Unit of Work | `UnitOfWork`, `PgUnitOfWork` | Related writes and their outbox jobs are saved together or not at all |
| Observer and Transactional Outbox | `EventPublisher`, `NotificationService`, `WebhookService`, `LiveUpdateService` | Events trigger emails, webhooks and live updates from the same transaction, so none is lost |
| Command | `JobHandler`, `JobRunner` | Resumed runs, emails, embeddings, webhooks, deadlines and retention as queued, retried work |
| Dependency Injection | `core/server/src/composition.ts` | Constructor injection from one composition root, without a container library |

## Structure

```
escale/
  package.json          workspace root: scripts only, no runtime dependencies
  .npmrc                supply-chain settings
  package-lock.json     lockfile, installed with `npm ci` everywhere
  .node-version         Node.js version for developers and CI
  .env.example          every environment variable, without secrets
  tsconfig.base.json    TypeScript settings shared by every package
  compose.yaml          quick start: Core, Web template and PostgreSQL
  .github/workflows/    CI: checks, tests, images and SDK release
  api/openapi.yaml      API contract, read at startup for the request validation
  core/                 ESCALE CORE: no user interface
    server/             @escale/server (private): run directly from its .ts files
      Dockerfile        image escale-core
      src/composition.ts  composition root
      src/main.ts       starts and stops the server
      src/cli.ts        operator commands (setup-link)
      src/domain/       entities, value objects, ports (interfaces)
      src/app/          services, one folder per module
        identity/       staff, customers, visitors, sessions, API keys
        llm/            ModelRouter: provider and model of each task
        tools/          ToolGateway, policy steps, registry, data policies, pending actions, built-in tools, audit
        procedures/     playbooks and their choice for a request
        knowledge/      collections, documents, search, suggestions
        agents/         agent runtime, guards, profiles, conversations, resolution, simulations
        tickets/        lifecycle, handover, inbox, deadlines
        files/          uploads and downloads
        events/         notifications and their email templates, webhooks, live updates
        admin/          settings, reports, topics
        privacy/        export, erasure, retention
        jobs/           job runner: handlers by kind, retries with backoff
      src/rest/         router built from the contract, handlers, middleware, SSE
      src/mcp/          MCP endpoint over ToolGateway
      src/infra/
        postgres/       repositories, job queue and outbox, search, notify; generated table types (db.d.ts)
        llm/            OpenAI-compatible and Anthropic-compatible adapters, decorators
        crypto/         SecretBox, PasswordHasher, AccessTokens, HostTokenVerifier
        captcha/        CAPTCHA verification
        clock/          the system clock behind the Clock port
        connectors/     HTTP connector, database connector, principal assertions, egress guard
        webhooks/       signed webhook sender
        email/          SMTP and HTTP adapters, DNS checks
        settings/       settings fixed by the environment
        files/          local disk and S3 adapters, encryption, malware scan
      src/config/       configuration from the environment, validated at boot
      src/logging/      structured JSON logs, request IDs
      migrations/       SQL migrations, applied at startup
      test/             test suites, architecture test, cross-principal suite, helpers
    sdk/                @escale/sdk: generated types, chat client, client-tool handlers
  deploy/postgres/      database initialization for Docker Compose
  examples/             demo store, headless client, scripted model, example data policies, load test
  scripts/              code generated from the contract and the database, supply-chain check
  docs/
    README.md           index of the documentation
    guides/             app use
    references/         Backlog.md, Architecture.md, Database.md
    diagrams/           PlantUML sources (*.puml)
    images/             PNG renders of the diagrams
```

The Web template is a repository of its own, next to this one:

```
escale-web-template/
  Dockerfile            image escale-web: static files behind a small web server
  server/               that web server: Caddy with only the parts it needs
  customer/             customer app: chat first, then tickets
  admin/                admin app: admin agent chat and review screens
  widget/               chat widget (script tag and iframe)
  shared/               chat, action card, theme, translations, analytics
  vendor/               @escale/sdk, until npm has it
  e2e/                  end-to-end tests, from a separate origin
```
