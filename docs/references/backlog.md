# Escale: objective and backlog

## Objective

**Status: validated by the maintainer on 8 Dec 2026; open to revision during development.** Escale is an open-source (MIT), self-hosted support engine that answers most customer questions instantly through an AI assistant, turns real problems into tracked tickets, publishes announcements and a FAQ, for one application per installation: the **host app**. The host app is either an external application that integrates Escale headless, with its own pages on the API and JS SDK, or Escale's own default web app.

### Problem

A small SaaS team needs support that answers most questions at once and handles real problems reliably, without running a heavy helpdesk or paying per agent. Open-source helpdesks are either heavy to run or keep key features (SLAs, audit logs, AI) in paid editions. None combines AI-first answering, announcements and a headless kit under a permissive licence.

### Users and roles

| Role | Who | What they do in Escale |
| --- | --- | --- |
| Customer | A user of the host app | Reads the FAQ, chats with the assistant, reports a problem as a ticket, follows tickets and announcements |
| Agent | A member of the host's support team | Answers tickets, writes internal notes, closes tickets |
| Administrator | Whoever runs support for the host | Sets up email, AI, knowledge base and FAQ, announcements, theme, languages, users |
| Host developer | The developer integrating Escale into the host app | Uses the API, webhooks and JS SDK; exposes context and tools |
| Operator | Whoever installs and maintains the server (often the administrator) | Installs, upgrades, backs up |
| AI assistant | System actor | Answers chats, detects important problems, replies to tickets when confident |

### Core interaction model

The model follows Stripe's support centre: an assistant chat first, then a tracked case when a real problem needs one.

1. **Chat:** the customer asks the assistant; instant answers come from the knowledge base and the host's read-only tools. Instant answers send no email.
2. **Ticket:** created when the customer explicitly reports a problem, or by the assistant inside the chat when it detects an important problem (transcript attached).
3. **Ticket list:** active and closed tickets; the customer opens one, reads the history, replies, attaches files, closes or reopens it.
4. **Notification:** an email goes to the customer when a person or the AI assistant replies to a ticket.
5. **Announcements:** incidents and news posted by the administrator, shown on a page and as a banner in the widget.
6. **FAQ:** the published knowledge base articles, browsed and searched by anyone; the same articles ground the assistant's answers.

Escale does customer support, announcements and the FAQ, and nothing else: no CRM, marketing, community forum or status monitoring.

Chat history is optional: the administrator chooses whether chats are kept for a set period and shown under "Recent chats".

### Success criteria

| Criterion | Target | How it is measured |
| --- | --- | --- |
| Install | Running in under 5 minutes from `docker compose up` on a 1 vCPU, 1 GB server | Timed fresh install in CI |
| Scale | The same code serves 1 to 1,000,000+ requests a month; growth means adding instances, not changing code | Load test at 1M requests a month with 3 app instances |
| Chat speed | First words of an assistant answer within 3 s at the 95th percentile (model time included) | Server timing logs |
| Self-service | No numeric target; the share of chats ending without a ticket and without a negative rating is tracked from launch | Reports screen |
| Reliability | No reply email lost: every outbound email has a tracked delivery status | Email log |
| Adoption | Public repository with demo, quick start and screenshots; a first host app in production | Release checklist |

### Scope of version 1

**In:** assistant chat over the knowledge base and host tools; ticket creation (explicit, or detected in chat); ticket list and conversation with files, close and reopen; reply emails and email intake; announcements; FAQ; admin inbox, ticket view, knowledge base, announcements and settings; themes; French and English; REST API, webhooks and JS SDK; GDPR access and erasure.

**Out:** anything beyond support, announcements and the FAQ (CRM, sales, community forum); phone and SMS; social channels; a hosted multi-tenant version; monitoring-driven status pages; marketing email; AI that performs actions (tools stay read-only).

### Constraints

| Constraint | Value |
| --- | --- |
| Licence | MIT, public on GitHub |
| Deployment | One application container plus PostgreSQL; minimum 1 vCPU and 1 GB RAM |
| Scaling | Stateless application instances behind a load balancer; PostgreSQL as the only required store; file storage on local disk or any S3-compatible service |
| Paid services | None apart from LLM APIs |
| LLM access | Provider-agnostic and switchable in settings, without code changes: any OpenAI-compatible endpoint (OpenAI, DeepInfra, Sail Research, local models) or any Anthropic-compatible endpoint (Anthropic's Messages API, and providers that serve it), each set by base URL, API key and model. Each task (chat answers, problem detection, embeddings) can use its own provider and model, with an optional fallback provider |
| Stack | TypeScript end to end: server on Node.js 26 LTS (one container image serving the API and the built web apps), JS SDK and web apps, with types generated from the OpenAPI spec for the server and the SDK. Decided 18 Dec 2026, replacing the Go server decided 8 Dec 2026 |
| Dependencies | npm supply-chain risk managed by design: few runtime packages, none allowed to run install scripts, versions installed only once 7 days old and without a trust downgrade, lockfile frozen, SDK published from CI with provenance. Rules in [architecture.md](architecture.md#dependencies-and-the-npm-supply-chain) |
| Team | The maintainer with AI coding agents |
| Timeline | A usable core for a first headless host app first; no hard deadline |

### Data and regulation

Escale stores personal data: names, email addresses, messages and attached files. Depending on the host app, attachments may include documents such as CVs, which can reveal sensitive details (health, origin, beliefs) even when nobody asked for them. The GDPR applies, and the AI Act transparency rule applies to the assistant.

- Only the data a feature needs is kept; tickets are deleted 24 months after they are solved, chats follow the administrator's retention setting.
- Data is encrypted in transit and at rest; secrets are encrypted.
- The LLM receives only the question, the relevant articles and the needed context, with personal details removed where possible; no provider trains on the data.
- Customers can get a copy of their data or have it erased through the host.

### Decisions on open points

| Topic | Decision |
| --- | --- |
| Metrics | Decided 18 Dec 2026: no Prometheus endpoint, which is more than a single-tenant install needs. JSON logs (route, status, duration) and the health probes cover operations; a metrics exporter returns as a new story if operators ask for one |
| Back-end language | Revised 18 Dec 2026. TypeScript on Node.js for the server, like the SDK and web apps. At 1M requests a month (about 0.4 a second) performance does not decide; one language for the maintainer and the AI agents, and API types shared by server and SDK, do. The cost is npm's supply-chain risk, accepted with the controls of the Dependencies constraint. Replaces Go for the server (8 Dec 2026) |
| Anonymous visitors | Revised 11 Dec 2026. The web app has two sides. Visitors see the announcements, chat with the assistant and can send a message to the support team by email, behind a CAPTCHA whose provider is configurable. Signed-in customers also create and follow tickets |
| Self-service target | No numeric target; measured in reports |
| Default LLM provider | None preset: setup asks for a provider (OpenAI, DeepInfra, Sail Research or a custom OpenAI-compatible URL) and shows whether it offers a data-processing agreement |
| AI access to attachments | A setting, off by default: when off, files go to people only; when on, the administrator is warned that file contents are sent to the LLM provider |

## Backlog

**Status: validated by the maintainer on 8 Dec 2026; open to revision during development.** 52 technical user stories in one ordered backlog, with no releases: work follows the overview table as far as each day allows. Because a host app may integrate headless, the API, the JS SDK and the server-side features come before the native customer pages. Priorities use MoSCoW (Must, Should, Could, Won't); acceptance criteria use Given / When / Then.

### Overview

Build order follows the table: dependencies first, then priority (Must, Should, Could). Stories a headless host app needs come first among the Musts.

| ID | Story | Priority | Depends on |
| --- | --- | --- | --- |
| US-01 | Server skeleton and container | Must | — |
| US-02 | Configuration and secrets | Must | 01 |
| US-03 | Persistence and migrations | Must | 01 |
| US-05 | API contract | Must | 01 |
| US-04 | Observability | Must | 01 |
| US-06 | Job queue | Must | 03 |
| US-08 | Staff accounts, roles and sessions | Must | 02, 03 |
| US-12 | Installation API keys | Must | 08 |
| US-10 | Customer identity from a host token | Must | 02 |
| US-07 | Rate limiting and bot protection | Must | 01 |
| US-40 | JS SDK | Must | 05 |
| US-13 | LLM provider layer | Must | 02 |
| US-15 | Knowledge base articles | Must | 03, 08 |
| US-16 | Knowledge search | Must | 06, 13, 15 |
| US-17 | Assistant chat | Must | 10, 13, 16 |
| US-19 | Prompt-injection and output guards | Must | 17 |
| US-23 | Ticket model and lifecycle | Must | 03 |
| US-27 | Attachments | Must | 02, 03 |
| US-24 | Create a ticket | Must | 10, 23, 27 |
| US-26 | Ticket conversation | Must | 24, 27 |
| US-25 | Customer ticket list | Must | 24 |
| US-18 | Ticket from chat | Must | 17, 24 |
| US-33 | Outbound email and reply notifications | Must | 02, 06, 23 |
| US-34 | Agent alerts for new tickets | Must | 33 |
| US-37 | Manage announcements | Must | 08 |
| US-38 | Announcements page | Must | 37 |
| US-52 | FAQ | Must | 15, 16 |
| US-29 | Agent inbox | Must | 08, 23 |
| US-30 | Agent ticket view | Must | 26, 29 |
| US-43 | Admin settings | Must | 08, 13, 33 |
| US-46 | GDPR export and erasure | Must | 10, 12, 23 |
| US-11 | Visitor chat and contact form | Must | 07, 10, 33 |
| US-41 | Customer web app | Must | 17, 25, 26, 38, 40, 52 |
| US-20 | Host tools | Should | 12, 17 |
| US-21 | Host customer context | Should | 10, 12 |
| US-45 | Signed webhooks | Should | 06, 12 |
| US-09 | Two-factor login for staff | Should | 08 |
| US-14 | Anthropic-compatible adapter and provider fallback | Should | 13 |
| US-28 | AI replies on tickets | Should | 16, 26 |
| US-32 | SLA targets and alerts | Should | 23, 33 |
| US-35 | Reply by email | Should | 26, 33 |
| US-36 | Email setup check | Should | 33 |
| US-47 | Retention jobs | Should | 06, 23 |
| US-48 | Staff audit log | Should | 08 |
| US-49 | Satisfaction rating | Should | 17, 26 |
| US-50 | Unanswered questions and reports | Should | 16, 17 |
| US-42 | Embeddable widget | Should | 17, 38, 40 |
| US-44 | Theme customization | Should | 41 |
| US-51 | Release kit | Should | all Must stories |
| US-22 | Chat history option | Could | 17 |
| US-31 | Saved replies and ticket merge | Could | 30 |
| US-39 | Announcement subscriptions | Could | 33, 38 |

Won't in v1: phone and SMS, social channels, hosted multi-tenant version, monitoring-driven status pages, marketing email, AI actions with side effects.

### Foundation and identity

**US-01 Server skeleton and container** — Must · Depends on: none

As the operator, I want Escale as one container image with the server and the web apps inside, so that installing takes minutes on a small server.

- Given a fresh 1 vCPU, 1 GB server with Docker, when `docker compose up` runs, then Escale and PostgreSQL start and the health endpoint answers within 5 minutes.
- Given the server started without a database URL, when it boots, then it exits with a clear message and a non-zero code.
- Given a dependency that declares an install script, when it is added, then `pnpm install` fails until the script is explicitly allowed or denied.
- Given a package version published less than 7 days ago, when the lockfile is resolved, then that version is not installed.

*Technical:* pnpm workspace (`server/`, `web/*`); the server runs its TypeScript directly on Node.js 26 (type stripping), checked by `tsc --noEmit` in CI; web apps built with Vite and copied into the image; multi-stage Dockerfile, minimal Node.js image. *Security/privacy:* runs as a non-root user on a read-only file system with the Node.js permission model on; no debug endpoints in release builds; the supply-chain settings of `pnpm-workspace.yaml` (no build scripts, 7-day release age, trust policy, no exotic sources) in place from the first commit; lockfile frozen in CI and in the image build; `pnpm audit --prod` in CI.

**US-02 Configuration and secrets** — Must · Depends on: US-01

As the operator, I want configuration from environment variables and secrets stored encrypted, so that no secret sits in code, logs or plain database columns.

- Given a missing required variable, when Escale starts, then it names the variable and exits.
- Given an LLM key saved in settings, when the database is read directly, then only ciphertext is visible.

*Technical:* typed configuration object, validated against a schema at boot; one master key from the environment encrypts stored secrets (AES-256-GCM); `.env.example` committed. *Security/privacy:* secrets never logged or returned by the API (write-only fields); key rotation documented.

**US-03 Persistence and migrations** — Must · Depends on: US-01

As a developer, I want versioned database migrations and repositories, so that the schema evolves safely across upgrades.

- Given a new version, when Escale starts, then pending migrations run once, inside a transaction, before traffic is served.
- Given two instances starting together, when migrations run, then a database lock lets only one apply them.

*Technical:* PostgreSQL 16+ with pgvector; SQL migrations shipped in the image and applied by a small runner of our own; repository interfaces in the domain, PostgreSQL implementations in infrastructure. *Security/privacy:* parameterized queries only; the database user has no superuser rights.

**US-04 Observability** — Must · Depends on: US-01

As the operator, I want structured logs, request IDs and health checks, so that I can see and fix problems quickly.

- Given any request, when it is logged, then the log line is JSON with a request ID, route, status and duration.
- Given the database is down, when `/readyz` is called, then it returns 503 while `/healthz` still returns 200.

*Technical:* a small JSON logger with the request ID carried by `AsyncLocalStorage`; no metrics endpoint: request counts and durations come from the logs. *Security/privacy:* logs carry IDs, never message bodies, emails, tokens or keys.

**US-05 API contract** — Must · Depends on: US-01

As a host developer, I want a versioned REST API described by an OpenAPI spec, so that I can build on Escale and generate clients.

- Given the spec, when CI runs, then server handlers and the spec are checked to match.
- Given an invalid request, when it is rejected, then the response uses one error format (RFC 9457 problem details) with no internal detail.

*Technical:* spec-first in `api/openapi.yaml`; routes under `/v1`; cursor pagination. *Security/privacy:* server-side allow-list validation on every field (type, length, format).

**US-06 Job queue** — Must · Depends on: US-03

As the system, I want background jobs stored in PostgreSQL with retries, so that emails, embeddings and webhooks survive restarts without an extra service.

- Given a job that fails, when it is retried, then it waits with exponential backoff and stops after a set number of tries, marked as failed.
- Given three instances, when jobs run, then each job is taken by one instance only.

*Technical:* `SELECT … FOR UPDATE SKIP LOCKED`; job handlers registered by type. *Security/privacy:* job payloads hold IDs, not personal data.

**US-07 Rate limiting and bot protection** — Must · Depends on: US-01

As the operator, I want limits per IP, per customer and per API key, so that abuse cannot drain the LLM budget or flood support.

- Given a customer over the chat limit, when they send another message, then they get a 429 with a retry time and no LLM call is made.
- Given a CAPTCHA provider is configured, when a public form is sent without a valid token, then it is rejected.

*Technical:* token buckets in memory per instance, shared counters in PostgreSQL for the LLM budget; optional CAPTCHA behind a `CaptchaVerifier` port, with the provider chosen in settings (Cloudflare Turnstile, hCaptcha or reCAPTCHA, whose verification calls differ only by URL). *Security/privacy:* IPs kept only in memory for limiting.

**US-08 Staff accounts, roles and sessions** — Must · Depends on: US-02, US-03

As an administrator, I want staff accounts with the roles admin and agent, so that each person sees and does only what their role allows.

- Given a first start, when no admin exists, then a one-time setup link creates the first admin.
- Given an agent, when they call an admin-only endpoint, then they get 403.
- Given 5 failed logins, when a sixth is tried, then the account waits before the next attempt.

*Technical:* passwords hashed with Argon2id; staff sign in through the public /v1 API like any client and get a short-lived access token plus a rotating refresh token (hashed at rest); no cookies, so no CSRF surface. *Security/privacy:* authorization checked on the server for every operation; sessions revoked on password change.

**US-09 Two-factor login for staff** — Should · Depends on: US-08

As an administrator, I want staff to use a second factor, so that a stolen password is not enough.

- Given 2FA is required, when a staff member logs in, then a TOTP code is asked before the session opens.
- Given lost devices, when recovery codes are used, then each works once.

*Security/privacy:* TOTP secrets encrypted (US-02); recovery codes hashed.

**US-10 Customer identity from a host token** — Must · Depends on: US-02

As a user of the host app, I want to be recognized by Escale without a second login, so that my chats and tickets follow me.

- Given a token signed by the host with the shared secret, when the web app sends it, then Escale creates or updates the customer (external ID, email, name, language) and returns a short-lived access token and a rotating refresh token, the session model every client uses, Escale's own web apps included; requests must come from an origin on the CORS allow-list, where Escale's own apps are listed like any other.
- Given an expired or badly signed token, when it is sent, then it is rejected and no customer is created.

*Technical:* short-lived JWT (HS256 or EdDSA), audience and expiry checked. *Security/privacy:* only external ID, email, name and language stored; the signing secret never reaches the browser.

**US-11 Visitor chat and contact form** — Must · Depends on: US-07, US-10, US-33

As a visitor who is not signed in, I want to chat with the assistant and, if needed, write to the support team, so that I get help before having an account.

- Given an anonymous visitor, when they chat, then answers work with the same limits as signed-in customers, and no ticket can be created.
- Given the visitor sends the contact form (email, message, optional chat transcript), when the CAPTCHA token is valid, then the message is emailed to the agents with the visitor's address as Reply-To, and a neutral confirmation is shown.
- Given a CAPTCHA provider is configured, when the form is sent without a valid token, then it is refused and no email is queued.

*Security/privacy:* recipients are the agents only, never an address the visitor types, so the form cannot relay mail; limits per IP and per address; the message is kept only until it is sent; anonymous chats deleted when the session ends unless chat history is on.

**US-12 Installation API keys** — Must · Depends on: US-08

As a host developer, I want scoped API keys, so that the host app's back end can call Escale with only the rights it needs.

- Given an admin creates a key, when it is shown, then it appears once and only its hash is stored.
- Given a key without the `knowledge:write` scope, when it writes an article, then it gets 403.

*Security/privacy:* keys prefixed for secret scanners (`esk_`); last use recorded; revocation immediate.

### AI and chat

**US-13 LLM provider layer** — Must · Depends on: US-02

As an administrator, I want to connect any OpenAI-compatible provider (OpenAI, DeepInfra, Sail Research, a local server) by base URL, key and model, so that I can switch provider without code changes.

- Given a provider is saved, when Escale tests it, then it checks chat, streaming, tool calling and structured output, and refuses a model that lacks what a task needs.
- Given separate settings for chat answers, problem detection and embeddings, when each task runs, then it uses its own provider and model.
- Given the provider times out, when a chat answer is pending, then the customer sees a clear message and can reach a person.

*Technical:* `LLMProvider` interface (chat stream, structured completion, embed) with an OpenAI-compatible adapter that speaks the Responses API or Chat Completions, set per provider by an "API style" setting and confirmed by the capability test; per-call timeout; a metering decorator records tokens and cost per task and stops calls once the budget cap is reached (US-07). *Security/privacy:* keys encrypted (US-02); requests carry no customer email or name unless a task needs them.

**US-14 Anthropic-compatible adapter and provider fallback** — Should · Depends on: US-13

As an administrator, I want to connect any Anthropic-compatible provider (Anthropic, or another that serves the Messages API) by base URL, key and model, and a fallback provider, so that I can use those models with all their features and the assistant keeps working when one provider fails.

- Given an Anthropic-compatible provider is saved, when Escale tests it, then the same capability test as US-13 runs, through the Messages API.
- Given the main provider returns errors or rate limits, when a request fails twice, then it goes to the fallback provider and the switch is logged.

*Technical:* second adapter behind the same `LLMProvider` interface, speaking the Messages API natively: Anthropic's OpenAI-compatible endpoint is meant for testing, ignores strict tool schemas and has no prompt caching; a decorator adds fallback and retries.

**US-15 Knowledge base articles** — Must · Depends on: US-03, US-08

As an administrator, I want to write and translate help articles, and import them through the API, so that customers (FAQ, US-52) and the assistant share the same trusted answers.

- Given an article in French and English, when a customer asks in English, then the English version is used.
- Given an article is unpublished, when the assistant searches, then it is not found.

*Technical:* Markdown body, language, status, tags; API import with `knowledge:write`. *Security/privacy:* Markdown rendered with a sanitizer; no raw HTML.

**US-16 Knowledge search** — Must · Depends on: US-06, US-13, US-15

As the assistant, I want to find the passages that answer a question, so that answers are grounded in the knowledge base.

- Given an article is saved, when the embedding job runs, then its chunks are indexed within a minute.
- Given a question, when search runs, then results combine full-text and vector similarity, filtered by language, each with a score.
- Given the embedding model changes, when the admin confirms, then the index is rebuilt in the background and search keeps working on the old index until done.

*Technical:* PostgreSQL full-text search plus pgvector; index records the embedding model.

**US-52 FAQ** — Must · Depends on: US-15, US-16

As a customer or a visitor, I want to browse and search the published help articles in my language, so that I can find an answer myself, without chatting or waiting.

- Given published articles, when the FAQ is fetched without a session, then it lists them grouped by tag, in the requested language, falling back to the default language when a translation is missing.
- Given a search, when I type a few words, then matching articles come back from full-text search, ranked, with no call to an LLM.
- Given an article is unpublished or deleted, when the FAQ or one of its links is opened, then it is no longer listed and its page answers 404.
- Given an article page, when I find no answer, then it offers the chat with the assistant.

*Technical:* the same articles as the assistant's knowledge base (US-15): one source, two uses. Public read-only operations (`security: []`) in the contract and the SDK; full-text search only, through the index of US-16; answers cacheable for 60 s. *Security/privacy:* only published articles and their translations are exposed, never tags or fields meant for staff; Markdown rendered with the sanitizer of US-15; search rate-limited like any public endpoint. Every published article is public, since the assistant may quote any of them to any visitor.

**US-17 Assistant chat** — Must · Depends on: US-10, US-13, US-16

As a customer, I want to ask a question and see the answer appear as it is written, with its sources, so that I get help at once.

- Given a question, when the assistant answers, then the first words appear within 3 s at the 95th percentile and the sources are listed under the answer.
- Given the search score is below the threshold, when the assistant cannot answer from sources, then it says so and offers to contact support instead of guessing.
- Given any answer, when it is shown, then it is labelled as coming from an AI assistant and marked in machine-readable form (author.kind = ai\_assistant in the API, a data attribute in HTML, a header in emails).
- Given an instant answer, when it is sent, then no email is sent.

*Technical:* Server-Sent Events stream; conversation stored as chat, not ticket; system prompt and threshold from settings. *Security/privacy:* the AI Act disclosure label is always shown; personal details stripped from the prompt where not needed.

**US-18 Ticket from chat** — Must · Depends on: US-17, US-24

As a customer, I want the assistant to open a ticket when my problem is important or when I ask for the support team, so that a real problem is tracked without starting over.

- Given the problem detector classifies a message as an important problem (a ticket category with a detection hint, such as payment, account access, data or legal, or an explicit request for a person), when the assistant proposes a ticket in that category and the signed-in customer confirms, then a ticket is created in the chat with the transcript attached.
- Given the customer asks to write to the support team, when they send their message, then it becomes a ticket.
- Given a ticket is created from a chat, when the customer opens the ticket list, then it is there with its number.

*Technical:* structured-output classifier using the detection model (US-13), run on each question in parallel with the search so it adds no wait; it picks among the ticket categories that have a detection hint, so the categories are configured once, in one list. A visitor is offered the contact form instead (US-11). *Security/privacy:* the customer always confirms before a ticket is opened in their name.

**US-19 Prompt-injection and output guards** — Must · Depends on: US-17

As the operator, I want customer messages and tool results treated as data, so that no one can make the assistant leak data or break its rules.

- Given a message containing instructions to ignore the system prompt, when it is processed, then the assistant keeps its rules and the attempt is logged.
- Given an answer that contains a secret pattern, another customer's data or a link outside an allow-list, when it is checked, then it is blocked and replaced by a safe message.

*Technical:* fixed prompt structure with delimited untrusted content; output filter; tests with an injection suite.

**US-20 Host tools** — Should · Depends on: US-12, US-17

As a host developer, I want to declare read-only tools (name, description, input and output schema, endpoint), so that the assistant can look up live data such as an order or account status in the host app.

- Given a declared tool, when the assistant calls it, then the request is signed, carries the customer's external ID only, and times out after 5 s.
- Given a tool result, when it is used, then it is treated as untrusted data (US-19).

*Security/privacy:* tools are read-only by design; HTTPS only; responses size-limited.

**US-21 Host customer context** — Should · Depends on: US-10, US-12

As an agent, I want the customer's context from the host app (plan, account status) beside the ticket, so that I don't ask what the system already knows.

- Given a context endpoint is set, when a ticket view opens, then the context is fetched and shown, cached for 5 minutes, and not stored.

**US-22 Chat history option** — Could · Depends on: US-17

As an administrator, I want to choose whether chats are kept for a set period and shown under "Recent chats", so that I balance convenience and data minimization.

- Given history is off, when the chat window closes, then the chat is deleted.
- Given history is on for 30 days, when 30 days pass, then the chat is deleted by the retention job.

### Tickets and agent side

**US-23 Ticket model and lifecycle** — Must · Depends on: US-03

As the system, I want one ticket lifecycle with explicit rules, so that every screen, email and webhook agrees on a ticket's state.

- Given the states Open, Waiting for customer, Solved and Closed, when a transition outside the allowed set is requested, then it is refused.
- Given an agent replies, when the reply is sent, then an Open ticket becomes Waiting for customer; a customer reply makes it Open again.
- Given a Solved ticket, when the customer reopens it within 14 days, then it becomes Open; after 14 days it is Closed and a reopen creates a new linked ticket.

*Technical:* ticket number human-readable (`ESC-1042`); every change stored as an event. *Security/privacy:* a ticket belongs to one customer; every read checks ownership.

**US-24 Create a ticket** — Must · Depends on: US-10, US-23, US-27

As a customer, I want to report a problem with a subject, a category, a description and files, so that support can act on it.

- Given a valid form, when it is sent, then the ticket is created, its number is shown and the agents are alerted (US-34).
- Given a description over 10,000 characters or a disallowed file, when it is sent, then a clear error names the field.

*Security/privacy:* only signed-in customers create tickets (visitors use the contact form, US-11); categories come from settings.

**US-25 Customer ticket list** — Must · Depends on: US-24

As a customer, I want my tickets in Active and Closed tabs with search and filters, so that I find any past problem.

- Given my tickets, when I open the list, then each row shows number, subject, status, last update and who answered last (assistant or person).
- Given a search by number or keyword, when it runs, then only my tickets match.

**US-26 Ticket conversation** — Must · Depends on: US-24, US-27

As a customer, I want to read the whole history of a ticket, reply, attach files, close or reopen it, so that I can follow my problem to the end.

- Given a ticket created from a chat, when I open it, then the chat transcript is shown at the top.
- Given I close my ticket, when I confirm, then it becomes Solved and support sees why.
- Given new replies, when the page is open, then they appear without reloading.

*Technical:* Server-Sent Events for live updates. *Security/privacy:* internal notes never sent to the customer side; enforced in the query, not the UI. A live-update subscription is accepted only for a ticket or chat the actor owns.

**US-27 Attachments** — Must · Depends on: US-02, US-03

As a customer, I want to attach files such as screenshots or a CV, so that support sees the problem.

- Given a file over the size limit (10 MB by default) or a type outside the allow-list, when it is uploaded, then it is refused.
- Given a file whose content does not match its extension, when it is checked, then it is refused.
- Given an attachment link, when someone other than the owner or staff opens it, then access is denied.

*Technical:* storage interface with local disk and S3-compatible adapters; signed short-lived download URLs; malware scan hook (ClamAV optional). *Security/privacy:* files encrypted at rest; never sent to the LLM unless the setting allows it; served with `Content-Disposition: attachment`.

**US-28 AI replies on tickets** — Should · Depends on: US-16, US-26

As a customer, I want a quick written answer from the AI assistant on my ticket when it is confident, so that I don't wait for a person on known problems.

- Given a new ticket, when the AI's confidence is above the threshold, then it posts a reply labelled as AI, the ticket waits for the customer, and the reply email is sent.
- Given confidence below the threshold or a sensitive category, when the AI drafts, then the draft is shown to agents only.

**US-29 Agent inbox** — Must · Depends on: US-08, US-23

As an agent, I want tickets waiting for a person listed first, with filters, so that I always know what to do next.

- Given open tickets, when I open the inbox, then they are sorted by waiting time, filterable by status, assignee, category and language.

**US-30 Agent ticket view** — Must · Depends on: US-26, US-29

As an agent, I want the full conversation, the chat transcript, what the AI tried and its sources, so that I answer without asking twice.

- Given a ticket, when I reply, then the customer sees it and gets the reply email.
- Given I write an internal note, when I save it, then only staff can see it.
- Given I assign or solve a ticket, when I save, then the change appears in the ticket's history.

**US-31 Saved replies and ticket merge** — Could · Depends on: US-30

As an agent, I want saved replies and to merge duplicate tickets, so that repeated work takes seconds.

- Given two tickets from the same customer, when I merge them, then messages are combined under one number and the other redirects to it.

**US-32 SLA targets and alerts** — Should · Depends on: US-23, US-33

As an administrator, I want target first-response and resolution times, with alerts before they are missed, so that nothing waits too long.

- Given a target of 24 h, when a ticket has waited 20 h, then assigned agents are alerted and the inbox marks it at risk.

### Email and announcements

**US-33 Outbound email and reply notifications** — Must · Depends on: US-02, US-06, US-23

As a customer, I want an email when a person or the AI assistant replies to my ticket, so that I don't have to keep checking.

- Given a reply by a person or the AI assistant on a ticket, when it is saved, then one email is queued in the customer's language with a link to the ticket.
- Given an instant chatbot answer, when it is sent, then no email is queued.
- Given several replies within 2 minutes, when emails are sent, then they are grouped into one.
- Given a send failure, when retries run out, then the email shows as failed in the email log and agents see it on the ticket.

*Technical:* `EmailSender` interface with an SMTP adapter; reply emails go through a job delayed 2 minutes with one deduplication key per ticket; templates in French and English; `Reply-To` carries the ticket token (used in US-35). *Security/privacy:* emails hold a summary and a link, not attachments; links require a session or a one-time token.

**US-34 Agent alerts for new tickets** — Must · Depends on: US-33

As an agent, I want an email when a new ticket arrives or a customer replies, so that I react quickly.

- Given a new ticket, when it is created, then all agents (or the assignee) get one email with the number, category and a link.

**US-35 Reply by email** — Should · Depends on: US-26, US-33

As a customer or agent, I want to answer by replying to the email, so that I don't have to open the web app.

- Given a reply to a notification, when it arrives, then quoted history is removed and the text is added to the right ticket.
- Given an email from an address that does not own the ticket, when it arrives, then it is quarantined, not added.

*Technical:* IMAP polling or an inbound webhook from the mail provider. *Security/privacy:* SPF and DKIM results checked; attachments go through US-27 checks.

**US-36 Email setup check** — Should · Depends on: US-33

As an administrator, I want Escale to check SPF, DKIM and DMARC for the sending domain, so that replies land in inboxes.

- Given a domain missing DKIM, when the check runs, then settings show the problem and the record to add.

**US-37 Manage announcements** — Must · Depends on: US-08

As an administrator, I want to post incidents and news in French and English, update their status and pin one, so that customers know what is happening.

- Given an incident, when it is posted, then it has a status (Investigating, Monitoring, Resolved), a start time and affected parts.
- Given an update, when it is saved, then it is added to the incident's timeline, not overwritten.

*Security/privacy:* Markdown sanitized; only admins publish.

**US-38 Announcements page** — Must · Depends on: US-37

As a customer, I want a public page with current incidents and news, so that I check it before contacting support.

- Given an open incident, when I visit the page or the web app, then a banner shows it at the top.
- Given the page, when it is fetched without a session, then it loads (public) and is cached for 30 s.

**US-39 Announcement subscriptions** — Could · Depends on: US-33, US-38

As a customer, I want to subscribe to incident updates by email, so that I learn when a problem is solved.

- Given I subscribe, when I confirm by email (double opt-in), then I receive updates, each with a one-click unsubscribe link.

### Front ends, integration, privacy and quality

**US-40 JS SDK** — Must · Depends on: US-05

As a host developer, I want a typed TypeScript SDK generated from the OpenAPI spec, so that a custom front end can do everything the native web app does.

- Given the spec changes, when CI runs, then the SDK is regenerated and its tests pass, or the build fails.
- Given the native web app, when it is built, then it uses only the SDK, never private endpoints.
- Given the SDK opens a live stream (a chat answer or ticket updates), when it connects, then it sends the access token in the Authorization header through a fetch stream, never in the URL, since the browser's EventSource cannot send headers.
- Given a route the server exposes, when CI compares the router with the OpenAPI spec, then any undocumented route fails the build.

*Technical:* published as `@escale/sdk` on npm, with chat streaming helpers; no runtime dependencies, so a host app installs one package. *Security/privacy:* the SDK never holds API keys, only customer session tokens; published only from CI through npm trusted publishing (OIDC, no long-lived token) with provenance; maintainer accounts use two-factor authentication.

**US-41 Customer web app** — Must · Depends on: US-17, US-25, US-26, US-38, US-40, US-52

As a customer, I want a fast, modern web app with the chat, my tickets, the announcements and the FAQ, in my language and in light or dark mode, so that I get help from any device.

The app has two sides: visitors see the announcements, the FAQ, the chat and the contact form (US-11); signed-in customers also see their tickets.

- Given a phone on a 4G connection, when the app first loads, then it is usable within 2 s and the JavaScript bundle stays under 150 KB compressed.
- Given my browser language is French, when I open the app, then it is in French, and I can switch to English.
- Given keyboard-only use, when I go through chat and tickets, then everything works and contrast meets WCAG 2.2 AA.
- Given the customer and admin apps are served from a different origin than the API, when the end-to-end tests run, then they all pass: the apps need nothing an external client could not get.

*Technical:* TypeScript, Preact and Vite, on `@escale/sdk` only; translations in JSON files open to contributors. *Security/privacy:* strict Content Security Policy; no third-party scripts or trackers.

**US-42 Embeddable widget** — Should · Depends on: US-17, US-38, US-40

As a host developer, I want one script tag that adds a chat button and the incident banner to any page, so that help is everywhere in the host app.

- Given the script on a page, when it loads, then it never blocks the page and runs isolated in an iframe.
- Given an open incident, when the widget opens, then the banner shows first.

**US-43 Admin settings** — Must · Depends on: US-08, US-13, US-33

As an administrator, I want one settings area for LLM providers, email, languages, ticket categories, retention, the attachments-to-AI switch and staff, so that I run Escale without editing files.

- Given the attachments-to-AI switch is turned on, when it is saved, then a warning explains that file contents go to the LLM provider and the change is recorded.
- Given an LLM provider is chosen, when it is shown, then the screen says whether it offers a data-processing agreement.

**US-44 Theme customization** — Should · Depends on: US-41

As an administrator, I want to set logo, colours and font and choose light, dark or high-contrast, so that Escale looks like the host app.

- Given brand colours, when they are saved, then contrast is checked and a failing pair is refused with a suggestion.

**US-45 Signed webhooks** — Should · Depends on: US-06, US-12

As a host developer, I want events (ticket created, escalated, solved, rated) sent to my endpoint, so that the host app can react.

- Given an event, when it is sent, then it carries an HMAC-SHA256 signature and timestamp, and is retried with backoff for 24 h on failure.

*Security/privacy:* payloads carry IDs and status, not message text.

**US-46 GDPR export and erasure** — Must · Depends on: US-10, US-12, US-23

As the host, I want to export or erase one customer's data through the API, so that the host app can answer access and erasure requests.

- Given an export request for a customer, when it completes, then a JSON archive lists their chats, tickets, messages and file references.
- Given an erasure request, when it completes, then their personal data and files are deleted, and ticket statistics remain without identity.

*Security/privacy:* requests need the `privacy:manage` scope and are recorded.

**US-47 Retention jobs** — Should · Depends on: US-06, US-23

As the operator, I want data deleted on schedule, so that Escale keeps nothing longer than needed.

- Given a ticket solved 24 months ago, when the nightly job runs, then the ticket and its files are deleted.

**US-48 Staff audit log** — Should · Depends on: US-08

As an administrator, I want a log of staff sign-ins and setting changes, so that I can check who did what.

- Given a setting change, when it is saved, then the log records who, when, and what changed, without secret values.

**US-49 Satisfaction rating** — Should · Depends on: US-17, US-26

As a customer, I want to say whether an answer helped, so that support improves.

- Given an assistant answer or a solved ticket, when I rate it, then one rating is stored and shown in reports.

**US-50 Unanswered questions and reports** — Should · Depends on: US-16, US-17

As an administrator, I want the questions the assistant could not answer and simple reports, so that I know which article to write next.

- Given low-score questions, when I open the list, then similar ones are grouped with a count and a button to write the article.
- Given the reports screen, when it opens, then it shows the share of chats without a ticket, response times and ratings.

**US-51 Release kit** — Should · Depends on: all Must stories

As a maintainer, I want a quick start, a demo, screenshots and automated checks, so that Escale is easy to adopt on GitHub.

- Given a fresh server, when CI runs the install test, then Escale is up in under 5 minutes.
- Given the load test, when it simulates 1M requests a month on 3 instances, then error rate stays under 0.1%.
