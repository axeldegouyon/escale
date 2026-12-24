# Escale – Backlog

## Objective

Escale is a self-hosted engine of AI agents for the customer service and the administration of one application per installation: the **host app**, such as an online store or a SaaS. **Chat is the main feature:** visitors, customers and administrators talk to an agent, which answers from a general knowledge base, follows the administrator's procedures, and acts in the host app through tools that Escale hosts and guards: search the catalog and help choose a product, look up an order, update a customer's details, issue a refund, send an email. What an agent cannot solve goes to human support staff through tickets.

Escale comes in two parts, kept apart in the code:

- **Escale Core** is the product: the server with its agents, tool gateway, tickets and knowledge, and its three integration surfaces, the **REST API** (with live streams), **webhooks** and the **JS SDK**. It has no user interface of its own.

- **The Escale Web template** is a ready-made front end built only on the SDK: the customer app, the admin app and the chat widget. A host app deploys it as it is, themes it, forks it, or ignores it and integrates the Core headless, as Sesamind does.

## User Stories

### US-01 – Core server skeleton and container

As the operator, I want Escale Core as one container image, and the quick start to start it with the Web template and PostgreSQL, so that installing takes minutes on a small server.

**Acceptance criteria**

- Given a fresh 1 vCPU, 1 GB server with Docker, when `docker compose up` runs, then the Core, the Web template and PostgreSQL start and the Core's health endpoint answers within 5 minutes.
- Given the Core image, when it runs, then it serves the API, the live streams and the MCP endpoint only: no HTML page and no static files.
- Given the server started without a database URL, when it boots, then it exits with a clear message and a non-zero code.
- Given a dependency that declares an install script, when it is added, then `npm install` fails until the script is explicitly allowed or denied.
- Given a package version published less than 7 days ago, when the lockfile is resolved, then that version is not installed.

The server is written in TypeScript on Node.js, like the SDK and the Web template.

| | |
|---|---|
| Technical | npm workspace with the Core (`core/server`, `core/sdk`) and the examples; the Web template lives in its own repository, `escale-web-template`; the server runs its TypeScript directly on Node.js (type stripping), checked by `tsc --noEmit` in CI; multi-stage Dockerfile, minimal Node.js image; the Web template has its own image (US-46). |
| Security | Runs as a non-root user on a read-only file system with the Node.js permission model on; no debug endpoints in release builds; the supply-chain settings of `.npmrc` (no install scripts unless allowed, 7-day release age, packages from the registry only) in place from the first commit; lockfile frozen in CI and in the image build; `npm audit --omit=dev` in CI. |
| Priority | Must |
| Depends on | – |

### US-02 – Configuration and secrets

As the operator, I want configuration from environment variables and secrets stored encrypted, so that no secret sits in code, logs or plain database columns.

**Acceptance criteria**

- Given a missing required variable, when Escale starts, then it names the variable and exits.
- Given a value that may differ between two stores, when the operator sets its variable in `.env`, then Escale uses it without a new image; for a setting of the admin app, the variable wins and the field shows as fixed.
- Given an LLM key or a connector credential saved in settings, when the database is read directly, then only ciphertext is visible.

| | |
|---|---|
| Technical | Typed configuration object, validated against a schema at boot; one master key from the environment encrypts stored secrets (AES-256-GCM); `.env.example` committed. |
| Security | Secrets never logged, never returned by the API (write-only fields) and never shown to an agent; key rotation documented. |
| Priority | Must |
| Depends on | US-01 |

### US-03 – Persistence and migrations

As a developer, I want versioned database migrations and repositories, so that the schema evolves safely across upgrades.

**Acceptance criteria**

- Given a new version, when Escale starts, then pending migrations run once, inside a transaction, before traffic is served.
- Given two instances starting together, when migrations run, then a database lock lets only one apply them.

| | |
|---|---|
| Technical | PostgreSQL 16+ with pgvector; SQL migrations shipped in the image and applied by a small runner of our own; repository interfaces in the domain, PostgreSQL implementations in infrastructure. |
| Security | Parameterized queries only; the database user has no superuser rights. |
| Priority | Must |
| Depends on | US-01 |

### US-04 – Observability

As the operator, I want structured logs, request IDs and health checks, so that I can see and fix problems quickly.

**Acceptance criteria**

- Given any request, when it is logged, then the log line is JSON with a request ID, route, status and duration.
- Given an agent run, when it ends, then one log line gives its ID, steps, tools called, tokens, cost and outcome, without message text or tool data.
- Given the database is down, when `/readyz` is called, then it returns 503 while `/healthz` still returns 200.

JSON logs (route, status, duration) and the health probes cover operations; there is no Prometheus endpoint.

| | |
|---|---|
| Technical | A small JSON logger with the request ID carried by `AsyncLocalStorage`; no metrics endpoint: request counts and durations come from the logs. |
| Security | Logs carry IDs, never message bodies, tool arguments or results, emails, tokens or keys. |
| Priority | Must |
| Depends on | US-01 |

### US-05 – API contract

As a host developer, I want a versioned REST API described by an OpenAPI spec, so that I can build on Escale and generate clients.

**Acceptance criteria**

- Given the spec, when CI runs, then server handlers and the spec are checked to match.
- Given an invalid request, when it is rejected, then the response uses one error format (RFC 9457 problem details) with no internal detail.

| | |
|---|---|
| Technical | Spec-first in `api/openapi.yaml`; routes under `/v1`; cursor pagination. |
| Security | Server-side allow-list validation on every field (type, length, format). |
| Priority | Must |
| Depends on | US-01 |

### US-06 – Job queue

As the system, I want background jobs stored in PostgreSQL with retries, so that emails, embeddings and webhooks survive restarts without an extra service.

**Acceptance criteria**

- Given a job that fails, when it is retried, then it waits with exponential backoff and stops after a set number of tries, marked as failed.
- Given three instances, when jobs run, then each job is taken by one instance only.

| | |
|---|---|
| Technical | `SELECT … FOR UPDATE SKIP LOCKED`; job handlers registered by type. |
| Security | Job payloads hold IDs, not personal data. |
| Priority | Must |
| Depends on | US-03 |

### US-07 – Rate limiting and bot protection

As the operator, I want limits per IP, per principal and per API key, so that abuse cannot drain the LLM budget, hammer the host app through tools, or flood support.

**Acceptance criteria**

- Given a customer over the message limit, when they send another message, then they get a 429 with a retry time and no LLM call is made.
- Given a CAPTCHA provider is configured, when a visitor session or a contact message is requested without a valid token, then it is refused.

| | |
|---|---|
| Technical | Token buckets in memory per instance, shared counters in PostgreSQL for the LLM budget (US-17); optional CAPTCHA behind a `CaptchaVerifier` port, with the provider chosen in settings (Cloudflare Turnstile, hCaptcha or reCAPTCHA). Per-tool limits belong to US-20. |
| Security | IPs kept only in memory for limiting. |
| Priority | Must |
| Depends on | US-01 |

### US-08 – Staff accounts, roles and sessions

As an administrator, I want staff accounts with the roles admin and support, so that each person sees and does only what their role allows.

**Acceptance criteria**

- Given a first start, when no admin exists, then a one-time setup link creates the first admin.
- Given a support member, when they call an admin-only endpoint, then they get 403.
- Given 5 failed logins, when a sixth is tried, then the account waits before the next attempt.

Staff roles are `admin` and `support`; "agent" always means an AI agent.

| | |
|---|---|
| Technical | Passwords hashed with Argon2id; staff sign in through the public /v1 API like any client and get a short-lived access token plus a rotating refresh token (hashed at rest); no cookies, so no CSRF surface. |
| Security | Authorization checked on the server for every operation; sessions revoked on password change. |
| Priority | Must |
| Depends on | US-02, US-03 |

### US-09 – Two-factor login and step-up

As an administrator, I want staff to use a second factor, and to prove their identity again before a destructive action, so that a stolen password or an unattended screen is not enough.

**Acceptance criteria**

- Given 2FA is required, when a staff member logs in, then a TOTP code is asked before the session opens.
- Given lost devices, when recovery codes are used, then each works once.
- Given a staff member confirms a destructive action, when their last proof of identity is more than 5 minutes old, then Escale asks for their TOTP code (or their password without 2FA) before the action runs.

| | |
|---|---|
| Technical | The access token carries the time of the last proof (`auth_time`); step-up refreshes it without a new sign-in. US-26 does not depend on this story: without 2FA, step-up uses the password. |
| Security | TOTP secrets encrypted (US-02); recovery codes hashed. |
| Priority | Should |
| Depends on | US-08 |

### US-10 – Customer identity from a host token

As a user of the host app, I want to be recognized by Escale without a second login, so that my conversations, tickets and actions follow me.

**Acceptance criteria**

- Given a token signed by the host with the shared secret, when a client (the host's front end, the widget or the Web template) sends it, then Escale creates or updates the customer (external ID, email, name, language) and returns a short-lived access token and a rotating refresh token, the session model every client uses, the Web template included; requests must come from an origin on the CORS allow-list, where the Web template's origin is listed like any other.
- Given an expired or badly signed token, when it is sent, then it is rejected and no customer is created.

| | |
|---|---|
| Technical | Short-lived JWT (HS256 or EdDSA), audience and expiry checked. The external ID is the claim that identity bindings use (US-19). |
| Security | Only external ID, email, name and language stored; the signing secret never reaches the browser. |
| Priority | Must |
| Depends on | US-02 |

### US-11 – Visitor sessions

As a visitor who is not signed in, I want a session without an account, so that I can chat with the visitor agent and get help before signing up.

**Acceptance criteria**

- Given an anonymous visitor, when they start a session (behind the CAPTCHA if one is configured), then they get a short-lived visitor token, chat with the visitor agent under the same limits as customers, and no ticket or action can be created.

Visitors chat with the visitor agent (read-only tools) and can leave a message for support through its contact tool (US-38), behind a CAPTCHA whose provider is configurable. Only signed-in customers have tickets and actions.

| | |
|---|---|
| Technical | – |
| Security | A visitor principal has no external ID, so no identity binding can resolve and every per-customer tool is out of reach; limits per IP; visitor conversations are never stored, since a visitor has no tickets. |
| Priority | Must |
| Depends on | US-07, US-10 |

### US-12 – Installation API keys

As a host developer, I want scoped API keys, so that the host app's back end can call Escale with only the rights it needs.

**Acceptance criteria**

- Given an admin creates a key, when it is shown, then it appears once and only its hash is stored.
- Given a key without the `knowledge:write` scope, when it writes a knowledge document, then it gets 403.

| | |
|---|---|
| Technical | – |
| Security | Keys prefixed for secret scanners (`esk_`); last use recorded; revocation immediate. An API key is a principal of its own and never acts as a customer. |
| Priority | Must |
| Depends on | US-08 |

### US-13 – Customer attributes

As a host developer, I want to pass a few attributes of the customer in the host token (plan, country, account age, VIP), so that the agent and the procedures use them without a tool call.

**Acceptance criteria**

- Given an attribute declared in the settings (name, type, allowed values, usable in prompts or in rules only), when a host token carries it, then it is validated and stored on the customer; an undeclared claim is ignored.
- Given an attribute marked "rules only", when the prompt is built, then it is not given to the model, but procedure rules can use it.

| | |
|---|---|
| Technical | – |
| Security | At most 20 attributes, no free text over 100 characters; attributes are personal data, exported and erased with the customer (US-45). |
| Priority | Must |
| Depends on | US-10 |

### US-14 – Audit trail

As an administrator, I want a log of who did what, staff and agents alike, so that I can check every action and every refusal.

**Acceptance criteria**

- Given a tool call, when it ends, then the trail records the principal, the audience, the tool version, the redacted arguments and their hash, the policy outcome, the confirmation or approval, the connector status and the duration, not the result.
- Given a setting, tool or profile change, a sign-in or a step-up, when it happens, then the trail records who, when and what changed, without secret values.
- Given the audit screen, when an admin filters by customer, tool or outcome, then matching entries are listed, and the trail cannot be edited through the API.

| | |
|---|---|
| Technical | – |
| Security | Append-only for the application role; arguments redacted by the tool's redaction list before storage. |
| Priority | Must |
| Depends on | US-03, US-08 |

### US-15 – Signed webhooks

As a host developer, I want events (conversation resolved, handover, ticket created, solved or overdue, action executed or rejected, email sent) sent to my endpoint, so that the host app can react.

**Acceptance criteria**

- Given an event, when it is sent, then it carries an HMAC-SHA256 signature and timestamp, and is retried with backoff for 24 h on failure.
- Given the webhook settings, when an endpoint is saved, then a test event can be sent and its delivery log is visible.

| | |
|---|---|
| Technical | – |
| Security | Payloads carry IDs, tool names and status, not message text or tool data. |
| Priority | Must |
| Depends on | US-06, US-12 |

### US-16 – LLM provider layer with tool calling

As an administrator, I want to connect any OpenAI-compatible provider (OpenAI, DeepInfra, Sail Research, a local server) by base URL, key and model, so that I can switch provider without code changes.

**Acceptance criteria**

- Given a provider is saved, when Escale tests it, then it checks chat, streaming, tool calling (including parallel calls and a strict schema) and structured output, and refuses a model that lacks what a task needs.
- Given separate settings for agent turns, guards, summaries and embeddings, when each task runs, then it uses its own provider and model.
- Given the provider times out, when an agent turn is pending, then the requester sees a clear message and the conversation can be handed over.

No LLM provider is preset: setup asks for a provider and shows whether it offers a data-processing agreement.

| | |
|---|---|
| Technical | `LLMProvider` interface (chat stream with tools, structured completion, embed) with an OpenAI-compatible adapter that speaks the Responses API or Chat Completions, set per provider by an "API style" setting and confirmed by the capability test; per-call timeout. |
| Security | Keys encrypted (US-02); requests carry no customer email or name unless a task needs them. |
| Priority | Must |
| Depends on | US-02 |

### US-17 – Usage metering and budgets

As an administrator, I want token and cost limits per run, per principal and per month, so that a looping agent or an abusive user cannot burn the budget.

**Acceptance criteria**

- Given an agent run reaches its step limit (8 tool calls by default) or its token limit, when it would continue, then it stops, tells the requester, and offers a handover.
- Given the monthly budget is reached, when an agent turn starts, then no LLM call is made, the requester is told support is available, and admins are alerted once.

| | |
|---|---|
| Technical | A metering decorator on `LLMProvider` records tokens and cost per task, profile and principal kind; shared daily counters in PostgreSQL. |
| Security | Counters carry no identity beyond the principal kind. |
| Priority | Must |
| Depends on | US-16 |

### US-18 – Tool registry

As an administrator, I want to define the tools the agents can use, each with a name, a description, an input schema, an output schema, the audiences that may use it and its risk level, so that the agents fit my app without code.

**Acceptance criteria**

- Given a tool definition, when it is saved, then its schemas are checked as JSON Schema, its name is unique, and it is stored as a new immutable version; publishing that version makes it the one the agents use.
- Given a tool marked read-only, when it is published for the visitor audience, then it is accepted; given a write or destructive tool, when it is published for visitors, then it is refused (security floor 2).
- Given a published tool, when an agent lists its tools, then it sees the name, description and input schema in the MCP tool format, with its annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`) set from the risk level.

Escale hosts every tool. Built-in tools cover Escale's own features; connector tools call the host app's HTTP API, or read and change the host's PostgreSQL through the database connector (reads and writes within a data policy, see US-27), as configured by the administrator. Tool definitions use MCP's format; its policy layer is the one place where security is enforced, and an MCP endpoint for outside clients is a Could. The host's own MCP servers are out of scope.

| | |
|---|---|
| Technical | Risk levels `read`, `write`, `destructive`; a tool is built in (implemented by Escale, US-38, US-42, US-37), a connector tool (US-21, US-27) or a client tool run by the SDK in the host page (US-62); versions are kept so every call, confirmation and audit entry names the exact definition it ran. |
| Security | Only admins edit tools; every change is audited (US-14); descriptions are written by admins and reviewed as part of the prompt, since a tool description steers the model. |
| Priority | Must |
| Depends on | US-08, US-14 |

### US-19 – Identity binding and ownership checks

As the operator, I want each tool to bind requester-dependent parameters to the signed-in principal and to check that results belong to them, so that no customer can reach another customer's data, whatever the model is told.

**Acceptance criteria**

- Given a tool whose `customer_id` parameter is bound to the customer's external ID, when the agent lists tools, then the parameter is not in the schema it sees; when it calls the tool, then Escale fills the value from the principal, and a call that tries to set it is refused.
- Given a tool with an ownership check (an output field that must equal a principal claim), when a result names another customer, then it is discarded, the agent is told "not found", and a security event is recorded.
- Given a customer-audience tool that reads or changes per-customer data, when it is published without a binding or an ownership check, then publication is refused (security floor 1).

| | |
|---|---|
| Technical | Bindings map a parameter to a claim of the principal (`customer.external_id`, `customer.email`, `staff.id`, `conversation.id`); ownership checks name a JSON Pointer in the output and a claim. The cross-principal test suite (success criteria) runs every built-in tool as customer A against customer B's data. |
| Security | This is the core containment rule; staff tools can bind `staff.id` for their own audit but are not limited to one customer. |
| Priority | Must |
| Depends on | US-18 |

### US-20 – Tool policy pipeline

As the operator, I want every tool call to pass the same ordered checks, whoever calls it (an Escale agent or an outside MCP client), so that security lives in one place.

**Acceptance criteria**

- Given a call, when it arrives, then the checks run in order: the tool is published and visible to the principal's audience and role; bindings are applied; arguments are validated against the input schema; per-tool and per-principal rate limits pass; the rules of the active procedure pass (US-31); the confirmation rule is met (US-26); then the connector runs; then the ownership check, the output schema and the output filter apply.
- Given a result, when it goes back to the agent, then it holds only the fields the tool's output allow-list names, at most 16 KB, and is wrapped as untrusted data.
- Given any check fails, when the call stops, then the agent gets a short reason it can explain, without internal detail, and the audit trail records which check refused it.

| | |
|---|---|
| Technical | Chain of Responsibility (`ToolPolicy` steps) inside `ToolGateway`, the single entry for listing and calling tools. |
| Security | The output allow-list keeps internal host fields (notes, margins, other users' IDs) out of the model's context. |
| Priority | Must |
| Depends on | US-18, US-19 |

### US-21 – HTTP connector

As an administrator, I want connector tools that call the host app's HTTP API, with a request built from the tool's arguments and a service credential, so that the agents can read and change data in my app.

**Acceptance criteria**

- Given a connector with a base URL and a credential, when a tool runs, then Escale builds the method, path, query and JSON body from the arguments by declared mappings (no string templates that execute code), sends it with the credential, and validates the response against the output schema.
- Given a request to a host outside the connector's base URL, a redirect to another origin, or an address in a private network that the connector does not allow, when it would be sent, then it is blocked and logged.
- Given every connector request, when it is sent, then it carries a short-lived signed principal assertion (who asks, for whom, which tool, which conversation), so the host can enforce its own permissions too.
- Given a timeout (10 s by default) or a response over 1 MB, when it happens, then the call fails cleanly and the agent is told the tool is unavailable.

| | |
|---|---|
| Technical | `ToolConnector` port with an HTTP adapter on `undici`, whose connection hook checks the resolved IP; the assertion is a JWT valid 60 s, signed with a key per connector. Write calls send an idempotency key derived from the pending action (US-26). |
| Security | Credentials encrypted and never shown to agents or returned by the API; the host app should check the assertion and its own permissions (documented for host developers), since Escale cannot see inside the host. |
| Priority | Must |
| Depends on | US-02, US-18, US-20 |

### US-22 – Ticket model and lifecycle

As the system, I want one ticket lifecycle with explicit rules and auto-close, so that every screen, email, agent and webhook agrees on a ticket's state.

**Acceptance criteria**

- Given the states Open, Waiting for customer, Solved and Closed, when a transition outside the allowed set is requested, then it is refused.
- Given a reply by staff or an agent, when it is sent, then an Open ticket becomes Waiting for customer; a customer reply makes it Open again.
- Given a ticket waiting for the customer with no reply for 7 days (configurable), when the deadline passes, then it becomes Solved and the customer is told.
- Given a threshold of 4 h (set by the administrator), when a ticket has been open or waiting for staff longer than that, then it is marked overdue once and the event is recorded; the mark is cleared when the ticket is answered or solved.
- Given a Solved ticket, when the customer reopens it within 7 days (configurable), then it becomes Open; after that it is Closed and a reopen creates a new linked ticket.

| | |
|---|---|
| Technical | Ticket number human-readable (`ESC-1042`); every change stored as an event; deadlines are scheduled jobs. |
| Security | A ticket belongs to one customer; every read checks ownership. |
| Priority | Must |
| Depends on | US-03, US-06 |

### US-23 – Attachments

As a customer, I want to attach files such as screenshots or a CV, so that support sees the problem.

**Acceptance criteria**

- Given a file over the size limit (10 MB by default) or a type outside the allow-list, when it is uploaded, then it is refused.
- Given a file whose content does not match its extension, when it is checked, then it is refused.
- Given a file uploaded in a chat, when no ticket is created within 24 h, then it is deleted.
- Given an attachment link, when someone other than the owner or staff opens it, then access is denied.

AI access to attachments is a setting, off by default: when off, files go to people only; when on, the administrator is warned that file contents are sent to the LLM provider.

| | |
|---|---|
| Technical | Storage interface with local disk and S3-compatible adapters; signed short-lived download URLs; malware scan hook (ClamAV optional). |
| Security | Files encrypted at rest; never sent to the LLM unless the setting allows it; served with `Content-Disposition: attachment`. |
| Priority | Must |
| Depends on | US-02, US-03 |

### US-24 – Create a ticket

As a customer, I want to report a problem myself or let the agent open the ticket for me, so that support can act on it.

**Acceptance criteria**

- Given a valid form or a confirmed `create_ticket` action, when it is saved, then the ticket is created with its category, the conversation transcript attached if any, and its number is shown.
- Given a description over 10,000 characters or a disallowed file, when it is sent, then a clear error names the field.

| | |
|---|---|
| Technical | – |
| Security | Only signed-in customers have tickets; categories come from settings. |
| Priority | Must |
| Depends on | US-10, US-22, US-23 |

### US-25 – Notification emails

As a customer or a staff member, I want an email when something waits for me, so that I don't have to keep checking.

**Acceptance criteria**

- Given a reply by a person or an agent on a ticket, when it is saved, then one email is queued in the customer's language with a link to the ticket; replies within 2 minutes are grouped into one.
- Given an instant chat answer, when it is sent, then no email is queued.
- Given a new ticket, a handover or a pending approval, when it happens, then support staff (or the assignee) get one email with a link.
- Given a ticket marked overdue (US-22), when it happens, then administrators (or the assignee) get one email with a link, never repeated for the same delay.
- Given a send failure, when retries run out, then the email shows as failed in the email log and staff see it on the ticket.

| | |
|---|---|
| Technical | `EmailSender` interface with an SMTP adapter and a signed HTTP one, for any other service; templates in French and English; emails are sent from a no-reply address, with a footer saying how to answer (in the chat or on the ticket). Escale reads no mailbox. |
| Security | Emails hold a summary and a link, never tool data or attachments; links require a session or a one-time token. |
| Priority | Must |
| Depends on | US-02, US-06, US-22 |

### US-26 – Confirmations and approvals

As a customer or an administrator, I want to see exactly what an action will do and confirm it before it runs, and a person to approve the dangerous ones, so that no mistake or manipulated agent changes data behind my back.

**Acceptance criteria**

- Given the agent calls a write tool, when the policy needs confirmation, then Escale stores a pending action with the tool version and the exact arguments, pauses the run, and shows an action card rendered by Escale from the tool's confirmation template and the stored arguments, with Confirm and Cancel.
- Given the requester confirms, when the action is still valid (unexpired, 15 minutes by default, unused, same arguments), then it runs once with an idempotency key, the run resumes and the agent reports the outcome; Cancel resumes the run with the refusal.
- Given a destructive tool requested by a customer, when they confirm, then a ticket is created (or the open one is used) to carry the pending action and the conversation, the action waits there for a support or admin approval, the customer is told it is pending, and staff are notified; given one requested by staff, when they confirm, then a step-up proof under 5 minutes old is required (US-09).
- Given a run that has read untrusted content (a host tool result, a document, a customer message for the admin agent), when it calls a write tool that is set to run without confirmation, then confirmation is required anyway.

Read tools run at once; write tools need the requester's confirmation; destructive tools also need a staff approval for customers and a fresh sign-in for staff. An administrator can require more, never less than the floors.

| | |
|---|---|
| Technical | `PendingAction` state machine (proposed, confirmed, awaiting approval, approved, executed, rejected, expired, failed); confirmation and approval are API operations on the action, never a message to the model. Over MCP (US-57), the same pending action is returned as an `input_required` result. |
| Security | Arguments of pending actions encrypted at rest and deleted as soon as the action is executed, rejected or expired; only the requester can confirm, only staff can approve, and nobody approves their own request; the card is the contract, so the model's wording plays no part in what runs. |
| Priority | Must |
| Depends on | US-20, US-24, US-25 |

### US-27 – Database connector

As an administrator, I want a connector that reads and changes the host app's PostgreSQL database within a data policy, so that the agents act on app data that has no API, without ever reaching another customer's rows, a secret column or critical data.

The data policy is written once per host app, when Escale is installed for it (an online store and a SaaS expose different tables); Escale provides the engine, the policy format and the setup assistant (US-55), not a policy for a given app. A policy lists **resources**, one per table or view exposed, each with:

| Setting | Meaning |
| --- | --- |
| Scope | `owned`: each row is linked to a customer by an ownership path (a column of the table, or a chain of foreign keys ending at the host's customer table) matched against the principal's external ID; `public`: rows anyone in the allowed audiences may read, such as a catalog; `staff`: staff only |
| Protected | The table holds critical data (products, prices, stock, payments, as the administrator decides): read-only for every audience, the admin agent included |
| Operations per audience | `read`, `update`, `insert`, `delete`; customers never get `delete`; visitors only `read` on `public` resources |
| Columns per audience | Columns readable, columns writable, columns that can filter; with constraints per writable column (allowed values, length, pattern, range) on top of the column's type |
| Description | What the resource and its columns mean, written for the model |

**Acceptance criteria**

- Given a published policy, when the connector is published, then Escale generates the resource's tools (such as `find_orders`, `get_order`, `update_order_address`) as ordinary tool versions, with the risk level from the operation (`read`, `write`, `destructive` for delete), confirmation templates that show the values before and after, and the policy's columns as their input and output schemas.
- Given a customer, when a read or a write on an `owned` resource runs, then the generated SQL always includes the ownership condition for that customer; a row of another customer is never selected, updated or counted, and the agent is told "not found".
- Given a write proposed to a customer or a staff member, when the action card is shown, then it lists the row and each changed column with its current and new value; when the action runs, the row is locked (`SELECT … FOR UPDATE`), and if it changed since the card was shown, the action is cancelled and a new card is proposed.
- Given a change that ran, when the requester asks to undo it in the same conversation, then the agent proposes the reverse change from the values in its context, as a new action to confirm.
- Given a staff principal, when a write runs, then it may target any customer's rows of a non-protected resource, after confirmation, by primary keys only (at most 50 rows per action, never a free condition), with a step-up for deletes.
- Given a protected resource or a secret column, when a tool would write it or expose it, then publication is refused (security floor 6); column names that look secret (password, hash, salt, token, secret, key, card, IBAN) cannot be made readable.
- Given a policy, when it is published, then Escale compares it with the privileges of the connector's database roles and warns when a role can do more than the policy allows, such as writing to a protected table.
- Given the host's schema changes (a column renamed or dropped), when the nightly check or a call finds the difference, then the affected tools are disabled until an administrator publishes the policy again.

The connector gives the agents tools to read and change the host's PostgreSQL within a data policy. Customers reach only the rows linked to them and only the columns the policy allows; staff reach every customer's rows with confirmation; protected tables (critical data such as products) stay read-only for every agent. Escale builds the engine, the policy format and the setup assistant; each host app (online store, SaaS) writes its own policy when Escale is installed for it.

| | |
|---|---|
| Technical | PostgreSQL only, through `pg`, one pool per role (read, write); the schema is introspected from the system catalogs and stored as a snapshot with the policy; SQL is built by Escale from the policy (identifiers only from the snapshot, always quoted; values always bound), never written by the model; reads in `READ ONLY` transactions with a 3 s statement timeout and 100 rows at most; each transaction first runs `set_config('escale.customer_id', …, true)` and the same for the principal kind, staff ID and request ID, so the host can add row-level security policies as a second line. Saved read-only queries (named SQL with bind parameters, single statement) remain available for joins and reports, under the same scope rules. |
| Security | The documentation asks for two roles: one with `SELECT` on the exposed columns, one with column-level `UPDATE` and `INSERT` grants matching the policy and nothing on protected tables; before and after values are never stored: they are shown on the action card and stay in the conversation context, and the audit trail records only the resource, the row's key and the names of the changed columns; a keyed hash of the row as shown detects a change made in the meantime; database credentials are sealed like every connector secret. |
| Priority | Must |
| Depends on | US-18, US-19, US-20, US-26 |

### US-28 – Knowledge collections and documents

As an administrator, I want to keep general knowledge (FAQ, policies, guides) in collections, write or import documents through the API or the admin agent, and choose which collections each agent profile uses, so that answers are grounded in what I wrote.

**Acceptance criteria**

- Given a document in French and English, when a customer asks in English, then the English version is used.
- Given a document is unpublished, when an agent searches, then it is not found.
- Given a collection not assigned to the visitor profile, when the visitor agent searches, then nothing from it comes back.

The host app's data (products, orders, accounts) is reached through tools and stays in the host app; general knowledge (FAQ, policies, guides) lives in Escale's knowledge base, in collections assigned to each agent profile, and is optional.

| | |
|---|---|
| Technical | Markdown body, language, status, tags, source URL; import of Markdown, text and HTML through the API with `knowledge:write`. |
| Security | Knowledge is general and never holds one customer's data, which comes only through bound tools; Markdown rendered with a sanitizer; no raw HTML. |
| Priority | Must |
| Depends on | US-03, US-08 |

### US-29 – Knowledge search

As an agent, I want a built-in search tool over my profile's collections, so that answers cite the right passages.

**Acceptance criteria**

- Given a document is saved, when the embedding job runs, then its chunks are indexed within a minute.
- Given a query, when `search_knowledge` runs, then results combine full-text and vector similarity, filtered by language and by the profile's collections, each with a score and its document.
- Given the embedding model changes, when the admin confirms, then the index is rebuilt in the background and search keeps working on the old index until done.

| | |
|---|---|
| Technical | PostgreSQL full-text search plus pgvector; the index records the embedding model; queries with no good result are kept as knowledge gaps for reports (US-43), with personal details removed and no link to a conversation. |
| Security | – |
| Priority | Must |
| Depends on | US-06, US-16, US-28 |

### US-30 – Agent profiles

As an administrator, I want one agent profile per audience (visitor, customer, admin), each with a system prompt, a model, its tools, its knowledge collections, its procedures (US-31), its limits and its handover rules, so that each agent fits my app and my tone.

**Acceptance criteria**

- Given a profile, when it is saved, then it is stored as a new version, and a conversation keeps the version it started with.
- Given a tool assigned to a profile, when the tool's audiences do not include the profile's audience, then the assignment is refused.

| | |
|---|---|
| Technical | Prompt assembled by Escale in fixed sections: Escale's non-editable rules (labels, security reminders, untrusted-data markers), the admin's system prompt and guidance, the customer attributes allowed in prompts (US-13), the matching procedure, the knowledge and tool instructions, the conversation. Defaults ship for the three audiences. |
| Security | The admin's prompt cannot remove Escale's rules; prompt changes are audited. |
| Priority | Must |
| Depends on | US-18, US-28 |

### US-31 – Procedures

As an administrator, I want to write procedures for the requests that matter (refund, cancellation, address change, choosing a product), each with when it applies, its steps in plain language, the tools allowed at each step and rules the agent cannot bend, so that the agent follows my policy, not its own idea of it.

**Acceptance criteria**

- Given a procedure "Refund" with the rule "order delivered less than 30 days ago", when a customer asks for a refund on an older order, then the `refund_order` tool is refused by the gateway, whatever the model says, and the agent explains the policy or hands over, as the procedure says.
- Given a conversation that moves from billing to cancelling, when the request changes, then the agent switches to the matching procedure without starting over.
- Given a procedure step that allows only some tools, when the agent calls another tool during that step, then the call is refused and audited.
- Given no procedure matches, when the agent answers, then it uses the profile's general instructions and tools.

| | |
|---|---|
| Technical | Procedures belong to a profile version; the runtime picks the procedure by a cheap classification of the request, then injects its steps; rules are declarative conditions (comparisons, and, or, dates, lists) over the arguments, the customer's attributes (US-13) and the results of earlier calls in the run, evaluated by a `ProcedurePolicy` step of the gateway, with no code execution. |
| Security | Rules can only add restrictions on top of the tool's own policy and the security floors; they hold even when the model follows another procedure or none. |
| Priority | Must |
| Depends on | US-20, US-30 |

### US-32 – Agent runtime

As the system, I want one agent loop that streams answers, calls tools through the gateway and survives restarts, so that every agent behaves the same and scales across instances.

**Acceptance criteria**

- Given a message, when the run starts, then the model is called with the profile's tools, each tool call goes through `ToolGateway`, results are fed back, and the loop ends with an answer or at the step limit.
- Given a run paused for a confirmation, when the confirmation arrives on any instance with the conversation state, then the run resumes from that state, not from the memory of an instance.
- Given a conversation without a ticket, when it runs, then no message or tool result is written to the database, the job queue or the logs; only the audit entry of each tool call (US-14) and the pending actions (US-26) are stored.
- Given a ticket is created from a conversation, when it is saved, then the transcript and the agent trace are stored on the ticket, and later runs on it continue from there.
- Given an answer, when it streams, then the requester sees progress while tools run ("Looking up your order…") and the text sentence by sentence.

| | |
|---|---|
| Technical | The conversation state (messages, tool calls and results, profile version, untrusted-content flag) is sealed by the server with authenticated encryption, bound to the principal and valid for 24 h after the last message; the client holds it and sends it back with each message, so any instance can continue; only runs on tickets are persisted in PostgreSQL, with their messages; independent read calls may run in parallel, write calls one at a time; cancellation when the requester leaves. |
| Security | Each run carries one principal from start to end; a run never changes principal, even when staff take over; the client can neither read nor alter the sealed state, and an altered, expired or foreign state is refused. |
| Priority | Must |
| Depends on | US-16, US-17, US-20, US-26, US-30 |

### US-33 – Prompt-injection and output guards

As the operator, I want messages, documents and tool results treated as data, and answers checked before they are sent, so that no one can make an agent leak data or break its rules.

**Acceptance criteria**

- Given text in a tool result or a document that gives instructions, when it reaches the model, then it sits inside marked untrusted-data blocks, and the run is flagged as having read untrusted content (US-26).
- Given an answer sentence that holds a secret pattern, another customer's identifier, or the system prompt, when the output guard checks it, then it is blocked before it is sent.

| | |
|---|---|
| Technical | `GuardPipeline` (input guards, output guards per sentence) with a cheap classification model for injection attempts. |
| Security | The guards are a second line; the security floors hold even if a guard misses. |
| Priority | Must |
| Depends on | US-32 |

### US-34 – Simulations

As an administrator, I want saved test conversations and simulated customers, run against a draft profile, procedure or tool before I publish it, so that a change does not break what worked.

**Acceptance criteria**

- Given test cases (a conversation, the tools the agent should or must not call, expected outcomes), when I run the suite on a draft, then each case passes or fails with the agent's trace, using recorded tool results instead of the host app.
- Given a simulated customer (a persona with a goal, such as "wants a refund for an order of 45 days"), when the simulation runs, then a model plays the customer for up to 10 turns, and the outcome is checked against the procedure's rules (refused, handed over, resolved).
- Given the preview, when I chat with a draft profile as a test principal, then it uses the draft without affecting live conversations.
- Given a draft profile, when I publish it, then its simulations run first, and a failing case blocks publication unless I override it, which is audited.
- Given a cross-customer attack case (asking for another customer's order), when it runs, then it must fail to obtain the data, whatever the prompt says.

| | |
|---|---|
| Technical | Simulations use the `simulation` LLM task, metered separately. |
| Security | Recorded tool results are test data written by the admin, not copies of real customers' data. |
| Priority | Must |
| Depends on | US-32 |

### US-35 – Agent chat

As a visitor, a customer or an administrator, I want to chat with my agent, see its progress and its action cards, and pick it up again while it is open, so that I get things done in one place. The chat is Escale's main feature: every other feature (actions, tickets, knowledge, emails) is reached from it first.

**Acceptance criteria**

- Given a principal, when they open a conversation, then it uses the profile of their audience, in their language.
- Given an agent message, when it is shown or sent through the API, then it is labelled as AI and carries a machine-readable mark (AI Act, Art. 50).
- Given a live conversation, when the agent streams, calls a tool or proposes an action, then the client receives each event through Server-Sent Events, in a documented event format (`text`, `tool_progress`, `action`, `resolution`, `handover`, `client_tool`).
- Given a conversation without a ticket, when it ends or stays quiet for 24 h, then nothing of it remains on the server.
- Given a customer with a ticket open, when they chat, then the agent sees the ticket's status and can continue it from the chat.

| | |
|---|---|
| Technical | Conversation API and SSE stream in the Core; the SDK reads the stream through fetch with the Authorization header and exposes a chat client that any front end can render. |
| Security | A conversation belongs to one principal; a live subscription is accepted only for a ticket the actor owns, or for staff. |
| Priority | Must |
| Depends on | US-10, US-11, US-32 |

### US-36 – Ticket conversation

As a customer, I want to read the whole history of a ticket, reply, attach files, close or reopen it, so that I can follow my problem to the end.

**Acceptance criteria**

- Given a ticket created from a conversation, when I open it, then the transcript and the actions the agent took are shown at the top.
- Given new replies, when the page is open, then they appear without reloading.

| | |
|---|---|
| Technical | Server-Sent Events for live updates. |
| Security | Internal notes and the agent trace are never sent to the customer side; enforced in the query, not the UI. |
| Priority | Must |
| Depends on | US-23, US-24 |

### US-37 – Email tool

As an agent, I want a built-in `send_email` tool, so that I can send a customer a written summary (an order recap, the steps we agreed on) or send a note to support staff.

**Acceptance criteria**

- Given a customer conversation, when the agent proposes `send_email`, then the recipient is bound to the customer's own email address, the action card shows the subject and the full text, and the email is sent from the no-reply address after the customer confirms.
- Given the admin agent, when it proposes an email to a customer, then the recipient is chosen by customer ID, never typed as an address, and the admin confirms.
- Given more than 3 emails to the same address in an hour from the tool, when another is proposed, then it is refused.

| | |
|---|---|
| Technical | Uses the notification pipeline of US-25 (templates, delivery log, retries); the body is plain text or limited Markdown rendered by Escale. |
| Security | No attachments and no arbitrary recipients, so the tool cannot relay mail; every send is audited. Escale does not read or answer inbound email. |
| Priority | Must |
| Depends on | US-18, US-25 |

### US-38 – Built-in support tools

As an agent, I want built-in tools for support, so that every installation can open tickets, follow them and hand over without writing a connector.

**Acceptance criteria**

- Given a customer conversation, when the agent calls `create_ticket`, `list_my_tickets`, `get_ticket`, `add_ticket_message`, `request_handover`, `mark_resolved` or `send_email` (US-37), then each acts only on the customer's own tickets and conversation, through the same policy pipeline as connector tools.
- Given `create_ticket`, when it is proposed, then the customer confirms it like any write action, with the category, subject and summary shown.
- Given the visitor agent's `contact_support` tool is called with an email and a message, when the visitor confirms it, then the message is emailed to support staff with the visitor's address as Reply-To, and a neutral confirmation is shown.

| | |
|---|---|
| Technical | – |
| Security | The built-in tools declare bindings like any tool and are part of the cross-principal test suite; recipients of the contact message are staff only, never an address the visitor types, so it cannot relay mail; limits per IP and per address; the message is kept only until it is sent. |
| Priority | Must |
| Depends on | US-18, US-24, US-35, US-37 |

### US-39 – Resolution and auto-close

As a customer, I want the agent to check that my problem is solved and close what is done, so that nothing stays open for nothing.

**Acceptance criteria**

- Given the agent thinks the request is resolved, when it calls `mark_resolved`, then the requester is asked "Did this solve it?" with Yes and No.
- Given Yes, when it is chosen, then the conversation closes as resolved; given No, it goes on; given no answer for 24 h (configurable), it closes and counts as unconfirmed.
- Given a ticket linked to the conversation, when the conversation closes as resolved by the customer, then the ticket becomes Solved (US-22).

| | |
|---|---|
| Technical | Without a ticket, the close is the expiry of the conversation state (US-32), so no job is needed; a linked ticket follows its own deadlines (US-22). |
| Security | – |
| Priority | Must |
| Depends on | US-22, US-35 |

### US-40 – Handover and support inbox

As support staff, I want conversations the agent cannot solve to arrive as tickets in an inbox, with the reason and a summary, so that I take over without asking the customer to repeat.

**Acceptance criteria**

- Given the agent calls `request_handover` (the customer asked for a person, a handover rule matched, or the agent is stuck), when it runs, then a ticket is created or reopened with the summary and the reason, the customer is told a person will answer, and staff are notified.
- Given a conversation that makes no progress (the same tool called with the same arguments three times, three clarifying questions in a row, or two negative replies from the customer), when the runtime detects it, then it hands over on its own, whatever the profile's rules, and records the reason.
- Given the inbox, when I open it, then tickets waiting for a person are sorted by waiting time, with pending approvals and overdue tickets in their own tabs, filterable by status, assignee, category and language.

The agent answers first and hands over to human support staff through tickets.

| | |
|---|---|
| Technical | Handover rules in the profile (keywords, categories, negative feedback) on top of the built-in no-progress detection. |
| Security | The summary is written from the conversation the customer saw; staff see the agent trace, the customer does not. |
| Priority | Must |
| Depends on | US-25, US-38 |

### US-41 – Ticket view with agent trace

As support staff, I want the full conversation, what the agent tried, the tools it called with their outcomes and its sources, so that I answer and act without starting over.

**Acceptance criteria**

- Given a ticket, when I reply, then the customer sees it and gets the reply email.
- Given I write an internal note, when I save it, then only staff can see it.
- Given a pending approval on the ticket, when I approve or reject it, then the action runs or is cancelled, and the customer is told.

| | |
|---|---|
| Technical | – |
| Security | – |
| Priority | Must |
| Depends on | US-36, US-40 |

### US-42 – Admin agent and built-in admin tools

As an administrator, I want an agent that can manage my app and help me run Escale, so that I run them by asking rather than clicking through screens.

**Acceptance criteria**

- Given the admin agent, when I ask for information (tickets waiting, overdue tickets, failed actions, a customer's recent tickets, knowledge gaps, resolution rate, usage), then it answers with built-in read tools.
- Given I ask it to change Escale's configuration (a tool, a procedure, a profile, a knowledge document, a setting), when it prepares the change, then it saves a draft and links to the review screen, where the change is compared side by side and published by a person; the agent itself cannot publish a tool, a procedure, a profile, a connector or a security setting (security floor 4).
- Given admin connector tools of the host app (refund an order, suspend a user), when they are assigned to the admin profile, then the agent uses them with confirmation, and with a step-up for destructive ones.
- Given built-in operational tools (assign tickets, invite a staff member, approve a pending action), when the agent proposes one, then it runs after confirmation.
- Given a support member, when they use the admin chat, then they get the admin profile's tools that their role allows (tickets and approvals, no configuration).

| | |
|---|---|
| Technical | Built-in admin tools wrap the application services, so the API, the review screens and the agent share one implementation. |
| Security | No built-in tool reveals a secret, lowers a security floor, deletes the audit trail or acts on another admin's step-up; bulk actions are limited to 50 items per call. |
| Priority | Must |
| Depends on | US-26, US-30, US-32 |

### US-43 – Ratings and resolution reports

As an administrator, I want the resolution rate, ratings and simple reports, so that I know whether the agent works and what to fix next.

**Acceptance criteria**

- Given an agent answer or a solved ticket, when the customer rates it, then one rating is stored, without the conversation.
- Given the reports screen or the API, when it opens, then it shows the resolution rate (confirmed by the customer, without handover, without a reopened ticket within 7 days) overall, per profile and per procedure, the actions proposed, confirmed, rejected and failed per tool, response times, ratings and knowledge gaps.

| | |
|---|---|
| Technical | Daily counters without identity; reports are API operations, used by the Web template and the admin agent. |
| Security | – |
| Priority | Must |
| Depends on | US-35, US-36 |

### US-44 – JS SDK

As a host developer, I want a typed TypeScript SDK generated from the OpenAPI spec, so that a custom front end can do everything the Web template does.

**Acceptance criteria**

- Given the spec changes, when CI runs, then the SDK is regenerated and its tests pass, or the build fails.
- Given the Web template, when it is built, then it uses only the SDK, never private endpoints.
- Given the SDK opens a live stream (a conversation or ticket updates), when it connects, then it sends the access token in the Authorization header through a fetch stream, never in the URL.
- Given a route the server exposes, when CI compares the router with the OpenAPI spec, then any undocumented route fails the build.

| | |
|---|---|
| Technical | Part of the Core, published as `@escale/sdk` on npm, with a chat client (streaming, action cards, resolution, client-side tools), sign-in helpers and typed calls for every operation; no runtime dependencies and no UI code, so it works with any framework. |
| Security | The SDK never holds API keys, only session tokens and the sealed conversation state, which it cannot read; published only from CI through npm trusted publishing with provenance; maintainer accounts use two-factor authentication. |
| Priority | Must |
| Depends on | US-05 |

### US-45 – GDPR export and erasure

As the host, I want to export or erase one customer's data through the API, so that the host app can answer access and erasure requests.

**Acceptance criteria**

- Given an export request for a customer, when it completes, then a JSON archive lists their attributes, tickets with transcripts, messages, actions and file references.
- Given an erasure request, when it completes, then their personal data, attributes, pending actions and files are deleted, the audit trail keeps entries without identity, and ticket statistics remain.

| | |
|---|---|
| Technical | – |
| Security | Requests need the `privacy:manage` scope and are recorded. Data in the host app is erased by the host. |
| Priority | Must |
| Depends on | US-10, US-12, US-13, US-22, US-26, US-36 |

### US-46 – Customer template app

As a visitor or a customer, I want a fast, modern web app that opens on the agent chat, with its action cards and my tickets, in my language and in light or dark mode, so that I get help from any device.

The app has two sides: visitors see the chat with the visitor agent; signed-in customers also see their action cards and their tickets.

**Acceptance criteria**

- Given the app opens, when it loads, then the chat is the home screen; tickets are one tap away.
- Given a phone on a 4G connection, when the app first loads, then it is usable within 2 s and the JavaScript bundle stays under 150 KB compressed.
- Given an action card, when it is shown, then its text comes from Escale's rendering of the stored arguments, and Confirm sends the confirmation operation for that action ID.
- Given keyboard-only use, when I go through chat, cards and tickets, then everything works and contrast meets WCAG 2.2 AA.
- Given the template is served from a different origin than the Core, when the end-to-end tests run, then they all pass: it needs nothing an external client could not get.

The Web template uses React with TypeScript and Vite, as static single-page apps without a server side. The widget's loader is plain TypeScript.

| | |
|---|---|
| Technical | Part of the Escale Web template, in its own package and image (static files behind a small web server), configured with the Core's URL; TypeScript, React and Vite (single-page app, no server rendering), on `@escale/sdk` only; translations in JSON files open to contributors; `Analytics` interface with adapters for Umami and for any HTTP service, off by default and without personal data. |
| Security | Strict Content Security Policy; no third-party scripts or trackers; agent text rendered as sanitized Markdown, never as HTML. |
| Priority | Must |
| Depends on | US-26, US-35, US-36, US-44 |

### US-47 – Admin template app

As an administrator or support staff, I want the admin agent chat as the home screen and review screens for inbox, tickets, approvals, tools, procedures, agent profiles, knowledge, simulations, reports, audit trail and settings, so that I can ask the agent and still see, check and publish everything.

**Acceptance criteria**

- Given the home screen, when I ask the admin agent for a change, then its action card or its draft link shows before and after, and step-up is asked when needed.
- Given a draft prepared by the admin agent or by me, when I open it on its review screen, then I see the side-by-side difference and the simulation results, and I publish it or drop it.
- Given the tools screen, when I edit a tool, then I see its versions, its policy (audiences, risk, bindings, ownership check, output allow-list, confirmation template).
- Given a support member, when they sign in, then they see the chat, inbox, tickets and approvals, not the configuration screens.

The main entry is a chat with the admin agent, with review screens for what needs a clear view: inbox and tickets, approvals, tools, procedures, agent profiles, knowledge, audit trail, settings. The admin agent drafts changes to Escale's configuration, and they are published on the review screens.

| | |
|---|---|
| Technical | Part of the Escale Web template; same stack and rules as US-46. |
| Security | Screens only call the public API through the SDK; configuration screens and admin tools are protected by the same server-side role checks. |
| Priority | Must |
| Depends on | US-40, US-41, US-42, US-44 |

### US-48 – Chat widget template

As a host developer, I want one script tag that adds a chat button to any page, so that the agent is everywhere in the host app.

**Acceptance criteria**

- Given the script on a page, when it loads, then it never blocks the page and runs isolated in an iframe served by the Web template.
- Given a signed-in user of the host app, when the widget opens, then it uses the host token flow (US-10), otherwise a visitor session (US-11).

| | |
|---|---|
| Technical | Part of the Escale Web template; the loader is plain TypeScript of a few KB, without React, so the host page stays light; the iframe reuses the customer app's React chat components and loads only when the chat is opened. |
| Security | – |
| Priority | Must |
| Depends on | US-35, US-44 |

### US-49 – Anthropic-compatible adapter and provider fallback

As an administrator, I want to connect any Anthropic-compatible provider by base URL, key and model, and a fallback provider, so that I can use those models with all their features and the agents keep working when one provider fails.

**Acceptance criteria**

- Given an Anthropic-compatible provider is saved, when Escale tests it, then the same capability test as US-16 runs, through the Messages API.
- Given the main provider returns errors or rate limits, when a request fails twice, then it goes to the fallback provider and the switch is logged.

| | |
|---|---|
| Technical | The official Anthropic SDK with a configurable base URL; tool definitions translated from the registry's JSON Schema to each API's format by the adapter. |
| Security | – |
| Priority | Should |
| Depends on | US-16 |

### US-50 – Tool test bench

As an administrator, I want to try a tool with sample arguments as a chosen test principal before publishing it, so that I see the exact request, the raw response and what the agent would receive.

**Acceptance criteria**

- Given a draft tool, when I run it on the bench, then the request is shown with the credential masked, followed by the response, the ownership check result and the filtered output.
- Given the tools screen of the admin template app, when I edit a tool, then the test bench opens beside it.
- Given a write or destructive tool, when I run it, then it is sent only after I confirm, and marked as a test in the audit trail.

| | |
|---|---|
| Technical | – |
| Security | – |
| Priority | Should |
| Depends on | US-21, US-47 |

### US-51 – AI work on tickets

As support staff, I want the agent to draft replies and propose actions on tickets, and to answer on its own when the profile allows it, so that known problems are solved without waiting.

**Acceptance criteria**

- Given a new ticket, when the profile allows autonomous replies for its category, then the agent replies, labelled as AI, and any action it proposes goes to the customer's confirmation as in chat.
- Given another ticket, when the agent drafts, then the draft and proposed actions are shown to staff only, who send, edit or drop them.

| | |
|---|---|
| Technical | – |
| Security | A ticket run carries the ticket owner as principal for customer tools; staff tools need a staff principal and therefore a person. |
| Priority | Should |
| Depends on | US-32, US-36 |

### US-52 – Retention jobs

As the operator, I want data deleted on schedule, so that Escale keeps nothing longer than needed.

**Acceptance criteria**

- Given a ticket solved 24 months ago, when the nightly job runs, then the ticket and its files are deleted.
- Given finished ticket runs older than 30 days, when the job runs, then their run details are deleted, and their audit entries remain.

| | |
|---|---|
| Technical | – |
| Security | – |
| Priority | Should |
| Depends on | US-06, US-22, US-26 |

### US-53 – Knowledge suggestions

As an administrator, I want the admin agent to draft knowledge documents from the answers support staff gave and from knowledge gaps, so that the knowledge base improves with every ticket a person solved.

**Acceptance criteria**

- Given a ticket solved by a person, with an answer that no document covers, when the nightly job runs, then a draft document is suggested with the question, the answer rewritten as general knowledge and a link to its source ticket.
- Given a suggestion, when I review it, then I edit and publish it, or drop it; nothing is published without a person.

| | |
|---|---|
| Technical | – |
| Security | Suggestions are written without the customer's name, email, order numbers or any data from tools; a suggestion whose text still matches personal data patterns is flagged. |
| Priority | Should |
| Depends on | US-28, US-36, US-42 |

### US-54 – Topic insights

As an administrator, I want conversations grouped by topic, with volume, resolution rate and handover rate per topic, so that I know which procedure or document to write next.

**Acceptance criteria**

- Given a conversation, when its first request is classified, then the counters of its topic are updated, with no text kept; a request that matches no topic counts as "Other".
- Given new tickets, when the nightly job runs, then it suggests new topics from them, which an admin accepts, merges or renames.
- Given the insights screen or the admin agent, when I ask for the topics with the lowest resolution rate, then they are listed with sample ticket links.

| | |
|---|---|
| Technical | The topic is set during the run by the same cheap classification that picks the procedure (US-31). |
| Security | Topics and counts hold no identity. |
| Priority | Should |
| Depends on | US-31, US-43 |

### US-55 – Data policy setup assistant

As an administrator installing Escale for my app, I want Escale to read my database schema and draft the data policy with me, so that configuring an online store or a SaaS takes an hour, not a week.

**Acceptance criteria**

- Given a database connector with its read role, when I start the assistant, then Escale lists the tables, columns and foreign keys, and the admin agent proposes a draft policy: the customer table, ownership paths found through foreign keys, secret columns hidden, tables that look like catalogs or payments marked protected, and descriptions for the model.
- Given the draft, when I review it on its screen, then I change any line, see the tools it would generate, run them on the test bench and the simulations, and publish it myself.
- Given the documentation, when I start from scratch, then two example policies (an online store and a SaaS) show typical resources, scopes and protected tables; they are examples to copy, never applied by default.

| | |
|---|---|
| Technical | – |
| Security | The assistant reads the schema, never the rows; the draft is never published by the agent (security floor 4). |
| Priority | Should |
| Depends on | US-27, US-42 |

### US-56 – Release kit

As a maintainer, I want a quick start, a demo host app with sample tools, screenshots and automated checks, so that Escale is easy to adopt on GitHub.

**Acceptance criteria**

- Given a fresh server, when CI runs the install test, then the Core and the Web template are up in under 5 minutes.
- Given the load test, when it simulates 1M requests a month on 3 Core instances, then error rate stays under 0.1%.
- Given the demo store, when the quick start runs, then a customer can look up an order and change its delivery address with a confirmation, end to end, in the Web template and through a headless example that uses only the SDK.

| | |
|---|---|
| Technical | The Core and the Web template are versioned and released separately; the template declares the Core API versions it supports. |
| Security | – |
| Priority | Should |
| Depends on | All Must stories |

### US-57 – MCP endpoint

As a host developer or an administrator, I want Escale's tools served over MCP to outside clients, such as a desktop assistant or another agent, so that the same guarded tools are usable outside Escale's chat.

**Acceptance criteria**

- Given an MCP client with a staff access token or an API key with the `mcp:tools` scope, when it lists tools, then it gets exactly the tools that principal may use, with bound parameters hidden.
- Given a write tool called over MCP, when it needs confirmation, then the result is `input_required` with the action card's text, and the action runs only after the confirmation arrives through Escale (the admin app, or the confirmation operation of the API), never from the MCP client's own answer.

| | |
|---|---|
| Technical | Streamable HTTP at `/mcp`, stateless, official TypeScript server SDK; the endpoint is a thin adapter over `ToolGateway`. |
| Security | No customer tokens on this endpoint; requests audited like any call. |
| Priority | Could |
| Depends on | US-20, US-26 |

### US-58 – Resolution-time tracking

As an administrator, I want to track how long tickets take to get a first answer and to be solved, so that I see where customers wait and why.

**Acceptance criteria**

- Given the reports, when they open, then they show the median and 90th-percentile first-response and resolution times, by category and by who solved the ticket (agent or person).

| | |
|---|---|
| Technical | `first_response_at` and `solved_at` stored on the ticket. |
| Security | – |
| Priority | Could |
| Depends on | US-22, US-43 |

### US-59 – Saved replies and ticket merge

As support staff or an administrator, I want saved replies and to merge duplicate tickets, from the ticket view or by asking the admin agent, so that repeated work takes seconds.

**Acceptance criteria**

- Given two tickets from the same customer, when an administrator merges them, or confirms the admin agent's `merge_tickets` proposal, then messages are combined under one number, the other redirects to it, and the customer is told.
- Given tickets from different customers, when a merge is requested, then it is refused.
- Given a saved reply, when staff insert it, then its placeholders (customer name, ticket number) are filled in and it can be edited before sending.

| | |
|---|---|
| Technical | – |
| Security | Merging is destructive (it cannot be undone): the admin agent's proposal needs confirmation and a step-up; only admins merge. |
| Priority | Could |
| Depends on | US-41, US-42 |

### US-60 – Email setup check

As an administrator, I want Escale to check SPF, DKIM and DMARC for the sending domain, so that notification emails land in inboxes.

**Acceptance criteria**

- Given a domain missing DKIM, when the check runs, then settings show the problem and the record to add.

| | |
|---|---|
| Technical | – |
| Security | – |
| Priority | Could |
| Depends on | US-25 |

### US-61 – Reading uploaded files

As a customer, I want the agent to read the screenshot or PDF I upload (an invoice, an error message), so that I don't have to type the order number or the error code.

**Acceptance criteria**

- Given the AI access to attachments setting is on, when a customer uploads an image or a PDF in the chat, then the agent can extract the fields a procedure asks for (order number, amount, error code) and shows them for the customer to check.
- Given the setting is off, when a file is uploaded, then it goes to people only and the agent says so.

| | |
|---|---|
| Technical | – |
| Security | Only after the malware scan; extracted values are treated as untrusted data and taint the run (US-26). |
| Priority | Could |
| Depends on | US-23, US-32 |

### US-62 – Client-side tools

As a host developer, I want tools that run in the host page through the SDK ("open the billing page", "highlight a field", "start the checkout with this product"), so that the agent can guide the customer in the interface.

**Acceptance criteria**

- Given a tool of kind `client`, when the agent calls it, then Escale validates it through the gateway like any tool and sends a `client_tool` event; the SDK calls the handler the host page registered and returns its result.
- Given the chat widget, when a client-side tool call arrives, then the widget passes it to the host page through `postMessage` to the origins the administrator allowed.
- Given no handler is registered, when the event arrives, then the SDK answers "unavailable" and the agent goes on without it.

| | |
|---|---|
| Technical | – |
| Security | Client tools can only be `read` or UI-only (no data changes on the server through them); a host page that changes data in a handler is a host decision, documented as needing the same confirmation. |
| Priority | Could |
| Depends on | US-18, US-44, US-48 |

### US-63 – Theme customization

As an administrator, I want to set logo, colours and font and choose light, dark or high-contrast, so that the Web template looks like the host app.

**Acceptance criteria**

- Given brand colours, when they are saved, then contrast is checked and a failing pair is refused with a suggestion.

| | |
|---|---|
| Technical | Theme settings stored in the Core and read by the template through the SDK, so a headless host app can use them too. |
| Security | – |
| Priority | Could |
| Depends on | US-46 |
