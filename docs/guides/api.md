# Escale API

For host developers who build on Escale Core. The Core's integration surfaces are the REST API with its live streams, signed webhooks and the JS SDK `@escale/sdk`; the Escale Web template uses exactly these, and nothing else. The contract is [`api/openapi.yaml`](../../api/openapi.yaml) (OpenAPI 3.1): the server's and the SDK's TypeScript types are generated from it, every request is validated against it, and CI fails when a route is missing from it. Escale's own web apps use the same public API, with no private endpoint.

## Conventions

- The versioned API lives under `/v1` as the features arrive; the health probes stay at the root.
- Errors use the [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details format (`application/problem+json`) and never carry internal details.
- A request that breaks the contract gets a 422 that lists each invalid field and the rule it breaks, without quoting the values: `{"status": 422, "errors": [{"field": "email", "reason": "must be a valid email"}]}`. Unknown parameters and body properties are refused too.
- A JSON body holds at most 1 MiB, 10,000 values and 32 levels of nesting.
- Lists are paginated with a cursor: send `limit` (1 to 100, 25 by default), then pass each answer's `next_cursor` as `cursor` until it is absent.
- Each response carries an `X-Request-ID` header, also written in the logs; quote it when reporting a problem.
- `GET /healthz` answers 200 while the process runs; `GET /readyz` answers 503 when the database is unreachable.

## Authentication

Every client authenticates the same way, the Escale Web template included (the MCP endpoint `/mcp` accepts the same staff access tokens, or an API key with the `mcp:tools` scope): with bearer tokens, never cookies, so there is no CSRF surface. Each operation of the contract states in `security` the tokens it accepts; `security: []` marks a public one.

- **Signing in.** `POST /v1/staff/sessions` with an email and a password answers an access token, valid 15 minutes, and a refresh token, valid 7 days. A sign-in lasts at most 30 days, whatever the refreshes: near its end, `expires_in` and `refresh_expires_in` give shorter lifetimes, and the member then signs in again. Send the access token as `Authorization: Bearer <access_token>`.
- **Refreshing.** Before the access token expires, or on a 401, `POST /v1/staff/sessions/refresh` with the refresh token answers a new pair. A refresh token works once. Presenting one that was already replaced ends the whole sign-in, since it means two parties hold it (a token revoked by a sign-out or a password change is only refused): refresh from one place at a time, and keep the refresh token out of reach of page scripts other than yours.
- **Signing out.** `POST /v1/staff/sessions/revoke` with the refresh token ends the sign-in: both tokens stop working at once.
- **Checks at every request.** The account and its sign-in are checked at every request, and the role is read then: a deactivation, a sign-out, a password change or a role change applies at once, not when the access token expires.
- **Errors.** A missing or invalid token is a 401 with `WWW-Authenticate: Bearer`, a valid token without the role an operation needs a 403. A wrong email and a wrong password get the same 401. From the fifth failed sign-in in a row, the account waits before the next attempt: one minute, then twice as long after each new failure, up to an hour. The answer is then a 429 whose `Retry-After` header gives the wait in seconds.

### Staff accounts

Staff members are administrators, who set Escale up, manage the accounts and configure the agents and tools, or support staff (role `support`), who answer tickets and approve customers' risky actions. The first administrator is created by the operator with the `setup-link` command (see [operations.md](operations.md#first-administrator)). An administrator then creates the other accounts with `POST /v1/staff`: the answer holds an invitation token, shown once, valid 7 days, that the new member uses with `POST /v1/staff/invitations/accept` to set their password. Passwords are 12 to 128 characters; length is the only rule.

## Agents, tools and actions

Escale's agents act in the host app through tools that Escale hosts and guards. For host developers, three rules matter:

- **Every connector request says who asks.** The `X-Escale-Principal` header carries a JWT valid 60 seconds, signed with the connector's assertion key (HS256), whose claims give the principal kind, the customer's external ID or the staff ID, the tool, the conversation and the request ID. Check it, and check your own permissions: Escale binds the customer's identity to the tool's parameters and checks ownership on the results it is told to check, but it cannot see inside your app.
- **Write requests carry an `Idempotency-Key` header.** A confirmed action runs once on Escale's side; a retried request after a timeout carries the same key, so your endpoint should apply it once too.
- **Changes are confirmed through the API, not through the chat.** An action waiting for its requester shows in the conversation stream as an `action` event with its ID and its card; `POST /v1/actions/{id}/confirm` or `/cancel` answers it, and staff use `/approve` or `/reject` for actions that need an approval. A headless host app renders the card as Escale gives it.

- **Procedures can refuse a call.** When a tool call breaks an active procedure's rule, the agent explains the policy or hands over; the conversation stream shows no action card, and the audit trail records the refused rule.
- **Client-side tools run in your page.** A `client_tool` event in the chat stream asks the page to run a handler registered with the SDK (open a page, highlight a field) and send back its result. Register only handlers that change nothing on your server without the same confirmation as a write tool.

## The chat stream

The chat is the Core's main surface. A conversation's stream sends `text` (answer sentences, labelled as AI), `tool_progress`, `action` (an action card to confirm), `resolution` ("Did this solve it?"), `handover` and `client_tool` events; the SDK's chat client turns them into calls a front end renders.

The typed JavaScript SDK (`@escale/sdk`), customer sign-in, the chat stream's exact format and webhooks are described here as their stories land.
