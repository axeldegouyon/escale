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
| SMTP server | Third party | Called by us | Outbound email from a no-reply address; Escale reads no mailbox |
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
| Platform | Configuration, routing, persistence, jobs, health, secrets, rate limits | `Main`, `Config`, `Router`, `Middleware`, `HealthHandler`, `Migrations`, `UnitOfWork`, `SecretBox`, `SecretReencryption`, `JobQueue`, `JobStore`, `JobRunner`, `JobHandler`, `Clock`, `CaptchaVerifier` |
| Identity | Staff, customers, visitors, sessions, API keys | `AuthService`, `StaffService`, `CustomerIdentityService`, `AuthHandler`, `StaffHandler`, `StaffUser`, `Principal`, `Role`, `Customer`, `AccessTokens`, `APIKey`, `PasswordHasher`, `HostTokenVerifier` |
| LLM access | Provider choice, fallback, redaction, budgets | `ModelRouter`, `LLMProvider`, `OpenAICompatibleProvider`, `AnthropicCompatibleProvider`, `FallbackProvider`, `RedactingProvider`, `MeteringProvider` |
| Tools | Registry, policy pipeline, connectors, confirmations, audit, MCP | `ToolGateway`, `ToolPolicy`, `ToolService`, `ToolHandler`, `ToolDefinition`, `ToolConnector`, `BuiltinConnector`, `ClientConnector`, `HttpConnector`, `EgressGuard`, `DatabaseConnector`, `DataPolicy`, `SqlBuilder`, `SchemaIntrospector`, `PrincipalAssertions`, `ActionService`, `ActionHandler`, `PendingAction`, `McpHandler`, `AuditService` |
| Procedures | Playbooks and their rules | `ProcedureService`, `ProcedureHandler`, `Procedure`, `ProcedurePolicy`, `RuleEvaluator` |
| Knowledge | Collections, documents, search, suggestions | `KnowledgeService`, `KnowledgeHandler`, `KnowledgeDocument`, `SearchIndex`, `PgSearchIndex` |
| Agents and chat | Agent loop, profiles, guards, conversations, simulations | `AgentService`, `AgentRunner`, `ContextBuilder`, `GuardPipeline`, `AgentProfileService`, `AgentProfileHandler`, `AgentProfile`, `AgentRun`, `ConversationService`, `ConversationHandler`, `Conversation`, `Message`, `BuiltinSupportTools`, `BuiltinAdminTools`, `SimulationService` |
| Tickets | Lifecycle, handover, inbox, overdue alerts | `TicketService`, `TicketHandler`, `Ticket`, `TicketStatus`, `AuthorKind`, `HandoverService`, `OverdueService` |
| Files | Uploads, encryption, malware scan | `AttachmentService`, `Attachment`, `FileStorage`, `LocalFileStorage`, `S3FileStorage`, `EncryptingFileStorage`, `MalwareScanner` |
| Events, email and webhooks | Reactions to domain events, live updates | `DomainEvent`, `EventPublisher`, `PgOutboxPublisher`, `NotificationService`, `EmailSender`, `DNSResolver`, `RealtimeBroker`, `EventStreamHandler`, `LiveUpdateService`, `WebhookService` |
| Administration and insights | Settings, reports, topics | `AdminHandler`, `SettingsService`, `ReportService`, `InsightService` |
| Privacy | Export, erasure, retention | `PrivacyService`, `PrivacyHandler`, `RetentionService` |
| SDK | Typed calls, chat client, client-tool handlers | `@escale/sdk` |
| Web template | Customer app, admin app, widget, theme | `CustomerApp`, `AdminApp`, `ChatWidget` |

### Packages

| Package | Use |
|---|---|
| Node.js | Runs the server; also provides cryptography (`node:crypto`) and the test runner (`node:test`) |
| `hono`, `@hono/node-server` | Router on web-standard `Request` and `Response`, SSE streaming |
| `ajv` | JSON Schema validation of requests and tool arguments, compiled once per operation |
| `pg`, `kysely` | PostgreSQL driver and typed SQL query builder, without an ORM |
| `openai`, `@anthropic-ai/sdk` | Official LLM clients with a configurable base URL, one adapter per API family |
| `@modelcontextprotocol/server` | MCP endpoint, mounted in Hono through its web-standard transport |
| `undici` | HTTP client of the HTTP connector, with a connection hook for the IP checks |
| `jose` | Access tokens and principal assertions |
| `nodemailer` | Email over SMTP |
| `aws4fetch` | S3 request signing over `fetch` |
| `react`, `react-dom`, `vite` | Static single-page apps of the Web template |
| `openapi-typescript`, `kysely-codegen` | API types from the contract, table types from the migrated database |
| `playwright` | End-to-end tests of the Web template, from a separate origin |
| `pnpm` | Workspace and install-time protections |

### Patterns

| Pattern | Where | Why |
|---|---|---|
| Hexagonal (ports and adapters) | `core/server/src` | Business rules stay independent of PostgreSQL, SMTP, LLMs, files and the host app |
| Modular monolith | `core/server/src/app` | One process to self-host, with clear module borders |
| Facade | `ToolGateway`, `AgentService` | One entry for every tool call and one for every agent turn |
| Chain of Responsibility | `ToolPolicy`, `Middleware`, `GuardPipeline` | Ordered checks, each able to stop a call, a request or an answer |
| Strategy | `ToolConnector`, `LLMProvider`, `ModelRouter` | How a tool runs and which model answers are chosen at run time from configuration |
| Builder | `SqlBuilder` | The only code path that builds SQL from a data policy for the host database, so there is one place to test against injection and scope escapes |
| Interpreter | `RuleEvaluator` | Procedure rules are data evaluated by a closed set of operators, never code |
| State | `TicketStatus`, `PendingActionStatus`, `ConversationStatus`, `AgentRunStatus` | Allowed transitions, deadlines and resumption in one place each |
| Adapter | `core/server/src/infra`, `core/server/src/mcp` | Third-party APIs and protocols behind Escale's own interfaces |
| Decorator | `FallbackProvider`, `RedactingProvider`, `MeteringProvider`, `EncryptingFileStorage` | Fallback, redaction, metering and file encryption without changing the adapters |
| Repository | `core/server/src/domain`, `core/server/src/infra/postgres` | Persistence stays out of the domain; tests use in-memory fakes |
| Unit of Work | `UnitOfWork`, `PgUnitOfWork` | Related writes and their outbox jobs are saved together or not at all |
| Observer and Transactional Outbox | `EventPublisher`, `NotificationService`, `WebhookService`, `LiveUpdateService` | Events trigger emails, webhooks and live updates from the same transaction, so none is lost |
| Command | `Job`, `JobHandler`, `JobRunner` | Resumed runs, emails, embeddings, webhooks, deadlines and retention as queued, retried work |
| Dependency Injection | `core/server/src/main.ts` | Constructor injection from one composition root, without a container library |

## Structure

```
escale/
  package.json          workspace root: scripts only, no runtime dependencies
  pnpm-workspace.yaml   workspace and supply-chain settings
  pnpm-lock.yaml        lockfile, installed with --frozen-lockfile everywhere
  .node-version         Node.js version for developers and CI
  api/openapi.yaml      API contract, read at startup for the request validation
  core/                 ESCALE CORE: no user interface
    server/             @escale/server (private): run directly from its .ts files; image escale-core
      src/main.ts       composition root
      src/cli.ts        operator commands (setup-link)
      src/domain/       entities, value objects, ports (interfaces)
      src/app/          services, one folder per module
        agents/         agent runtime, profiles, conversations, resolution
        tools/          ToolGateway, policy steps, registry, pending actions, procedures, built-in tools
        insights/       resolution reports, topics, knowledge suggestions
        jobs/           job runner: handlers by kind, retries with backoff
      src/rest/         router built from the contract, handlers, middleware, SSE
      src/mcp/          MCP endpoint over ToolGateway
      src/infra/
        postgres/       repositories, job queue and outbox, search, notify; generated table types (db.d.ts)
        llm/            OpenAI-compatible and Anthropic-compatible adapters, decorators
        crypto/         SecretBox, PasswordHasher, AccessTokens
        clock/          the system clock behind the Clock port
        connectors/     HTTP connector and database connector
        email/          SMTP adapter
        files/          local disk and S3 adapters
      src/config/       configuration from the environment, validated at boot
      src/logging/      structured JSON logs, request IDs
      migrations/       SQL migrations, applied at startup
      test/             test suites, architecture test, cross-principal suite, helpers
    sdk/                @escale/sdk: generated types, chat client, client-tool handlers
  deploy/postgres/      database initialization for Docker Compose
  template/             ESCALE WEB TEMPLATE: imports @escale/sdk only; image escale-web
    customer/           customer app: chat first, then tickets
    admin/              admin app: admin agent chat and review screens
    widget/             chat widget (script tag and iframe)
    shared/             chat, streaming renderer, action card, theme
  docs/
    README.md           index of the documentation
    guides/             app use
    references/         backlog.md, architecture.md, database.md
    diagrams/           PlantUML sources (*.puml)
    images/             PNG renders of the diagrams
```
