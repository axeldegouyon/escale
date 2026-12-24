# Escale – Database

Escale uses PostgreSQL with pgvector.

## Entities

![Data model](../images/logical-data-model.png)

### Identity

| Entity | Content |
|---|---|
| `staff_users` | An administrator or support member |
| `staff_recovery_codes` | A single-use code for a lost second factor |
| `customers` | A signed-in user of the host app; a visitor has a short-lived token and no row |
| `sessions` | A refresh token of a staff member or a customer |
| `api_keys` | A key of the host's back end |
| `one_time_tokens` | A setup or invitation link |

### Settings

| Entity | Content |
|---|---|
| `settings` | General settings |
| `email_settings` | Outbound email |
| `host_settings` | How host tokens are checked |
| `theme_settings` | Look of the Web template |

### LLM access

| Entity | Content |
|---|---|
| `llm_providers` | An OpenAI-compatible or Anthropic-compatible provider |
| `llm_task_models` | The model used for a task (agent turns, guards, summaries, embeddings) |
| `llm_usage_daily` | Shared usage counters for the budgets |

### Tools

| Entity | Content |
|---|---|
| `tool_connectors` | A connection to the host app's API or database |
| `data_policies` | A version of what a database connector may reach |
| `data_resources` | A host table or view exposed by a policy |
| `tools` | A tool the agents can use |
| `tool_versions` | An immutable definition of a tool |
| `tool_calls` | The audit entry of a tool call, from a chat, a ticket, MCP or the test bench: principal, redacted arguments and outcome, without the result |
| `pending_actions` | An action that waits for a confirmation or an approval; its card is rendered from the tool version and the arguments, never stored |

### Agents and conversations

| Entity | Content |
|---|---|
| `agent_profiles` | The agent of one audience |
| `agent_profile_versions` | A version of a profile; a conversation keeps the one it started with |
| `profile_tools` | A tool assigned to a profile version |
| `profile_collections` | A knowledge collection assigned to a profile version |
| `procedures` | A playbook for one kind of request |
| `topics` | A subject that groups requests for the insights |
| `agent_runs` | One agent turn on a ticket, which can pause and resume |
| `simulation_cases` | A test conversation or a simulated customer |
| `simulation_results` | The result of a case on a profile version |

A conversation has no table: its state is sealed by the server and held by the client. When a ticket is created from it, its messages become `ticket_messages` and its runs become `agent_runs`.

### Knowledge

| Entity | Content |
|---|---|
| `knowledge_collections` | A group of documents |
| `knowledge_documents` | A document in one language |
| `knowledge_chunks` | A searchable passage of a document |
| `embedding_indexes` | A vector index built with one embedding model |
| `chunk_embeddings` | The vector of a chunk in an index |
| `knowledge_gaps` | A question the knowledge base could not answer |
| `knowledge_suggestions` | A draft document that waits for a review |

### Tickets

| Entity | Content |
|---|---|
| `ticket_categories` | A kind of request |
| `tickets` | A customer's problem followed by support |
| `ticket_messages` | A message of the chat transcript, a reply, an internal note or an AI draft |
| `ticket_events` | A change on a ticket |
| `attachments` | An uploaded file; its content is in the file storage |
| `ratings` | A customer's rating of an answer or a ticket |
| `saved_replies` | A reusable staff reply |

### Email and webhooks

| Entity | Content |
|---|---|
| `contact_requests` | A visitor's message to support, until it is sent |
| `email_messages` | The log of a sent email, without its content |
| `webhook_endpoints` | A host URL that receives events |
| `webhook_deliveries` | An event sent to an endpoint |

### Audit, privacy and platform

| Entity | Content |
|---|---|
| `audit_log` | Sign-ins, changes, confirmations, approvals and security events; tool calls are in `tool_calls` |
| `privacy_requests` | An export or erasure request |
| `jobs` | Background work |
| `report_counters` | Daily figures without identity |

## Personal Data

| Data | Where | Why we keep it | Deleted when |
|---|---|---|---|
| Customer external ID, email, name, language and at most 20 declared attributes | `customers` | Recognize the customer, reply in their language and email them | On erasure; the audit trail keeps its entries, whose IDs then lead to nobody. Nothing is stored about a visitor, except a contact message |
| Conversations without a ticket | Nowhere: sealed state held by the client | Let the agent follow the chat | The state is refused 24 hours after the last message |
| Agent runs on tickets | `agent_runs` | Show staff what the agent did | 30 days after the run ends, or on erasure |
| Tool calls, with redacted arguments | `tool_calls` | Audit every call and every refusal | Not deleted, erasure included: personal arguments are redacted before storage |
| Exact arguments of an action, which can hold an address or an order | `pending_actions` | Run the action exactly as it was confirmed or approved | The arguments are cleared once the action runs, fails, is rejected or expires. The row is deleted 30 days later, or on erasure |
| Tickets with their chat transcript, and files, which can hold sensitive documents such as a CV | `tickets`, `ticket_messages`, `attachments`, file storage | Let support follow and solve the customer's problem | 24 months after the ticket is solved; a file uploaded in a chat that gets no ticket, after 24 hours. On erasure, the messages and files are deleted; the ticket keeps only its category, dates and statuses |
| Ratings and their comments | `ratings` | Measure the quality of answers and support | On erasure |
| Visitor contact messages | `contact_requests` | Pass the message to staff | Once emailed to staff |
| Email recipients | `email_messages` | Track the delivery of emails | With their customer or ticket |
| Export archives | `privacy_requests`, file storage | Deliver a requested data export | When `archive_expires_at` passes |
| Staff identity and sign-ins | `staff_users`, `sessions`, `one_time_tokens`, `audit_log` | Sign staff in and record who did what | With the staff account; the name stays in `audit_log.actor_label` |

**Never stored:** Tool results and IP addresses.

## Security

### Access

| Who | Can do | Cannot do |
|---|---|---|
| Escale's application role | Read and write Escale's data, and add entries to `audit_log` and `tool_calls` | Update or delete entries in `audit_log` and `tool_calls`, or use superuser rights |
| Superuser | Create the pgvector extension, once | Not used by Escale itself |

### Conventions

| Rule | Reason |
|---|---|
| Primary keys are UUIDv7, generated by the application | They are known before the insert, sort by time and reveal no row counts |
| Ticket numbers come from a sequence (`ESC-1042`) | They are for people; `id` stays the key everywhere |
| Secrets are sealed with AES-256-GCM in `*_encrypted` columns | A copy of the database reveals no secret, and a key rotation finds the columns by their name |
| Refresh tokens, API keys, links, recovery codes and passwords are hashed in `*_hash` columns, with Argon2id for passwords | A copy of the database opens no session |
| Closed lists are `text` with a `CHECK` | A value is added or removed in a simple migration |
| Every text a client can send has a length `CHECK` | Last line of defence behind the API validation |
| `staff_users.totp_last_step` keeps the step of the last one-time code | A code that somebody saw cannot be used a second time |
| Languages and emails use the `language_code` and `email_address` domains | One rule everywhere |
| Times are `timestamptz`, set by the application, without triggers | Business rules stay in TypeScript, where they are tested |
| Every foreign key states what deleting its target does, and has an index (except `updated_by` in the settings tables) | Privacy and retention deletes neither fail nor scan whole tables |
| `audit_log` and `tool_calls` hold IDs without foreign keys, except the tool version, which is never deleted | Deleting a run, a customer or a staff member never has to change an append-only table |
| A version number is unique within its parent, and a published version belongs to the row that names it | A tool, profile or connector can never run another one's version |
| Settings are typed columns in single-row tables | Each setting is constrained by the database |
| Only SQL migrations change the schema, applied at startup in one transaction under a lock | One source of truth, and one instance migrates at a time |
| A migration applied to an installed database is never edited | Installed databases upgrade safely |
