# Escale – Database

Escale uses PostgreSQL with pgvector.

## Entities

![Data model](../images/logical-data-model.png)

### Identity

| Entity | Content |
|---|---|
| `staff_users` | An administrator or support member |
| `staff_recovery_codes` | A single-use code for a lost second factor |
| `customers` | A user of the host app, or an anonymous visitor |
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
| `tool_calls` | A tool call and its outcome, without the result |
| `pending_actions` | An action that waits for a confirmation or an approval |

### Agents and conversations

| Entity | Content |
|---|---|
| `agent_profiles` | The agent of one audience |
| `agent_profile_versions` | A version of a profile; a conversation keeps the one it started with |
| `profile_tools` | A tool assigned to a profile version |
| `profile_collections` | A knowledge collection assigned to a profile version |
| `procedures` | A playbook for one kind of request |
| `topics` | A subject that groups conversations for the insights |
| `conversations` | A chat between a person and an agent |
| `messages` | A message of a conversation |
| `agent_runs` | One agent turn, which can pause and resume |
| `simulation_cases` | A test conversation or a simulated customer |
| `simulation_results` | The result of a case on a profile version |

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
| `ticket_messages` | A reply, an internal note or an AI draft |
| `ticket_events` | A change on a ticket |
| `attachments` | An uploaded file; its content is in the file storage |
| `ratings` | A customer's rating of an answer or a ticket |
| `saved_replies` | A reusable staff reply |

### Email and webhooks

| Entity | Content |
|---|---|
| `contact_requests` | A visitor's message to support |
| `email_messages` | The log of a sent email, without its content |
| `webhook_endpoints` | A host URL that receives events |
| `webhook_deliveries` | An event sent to an endpoint |

### Audit, privacy and platform

| Entity | Content |
|---|---|
| `audit_log` | Who did what, staff and agents alike |
| `privacy_requests` | An export or erasure request |
| `jobs` | Background work |
| `report_counters` | Daily figures without identity |

## Personal Data

| Data | Where | Why we keep it | Deleted when |
|---|---|---|---|
| Customer external ID, email, name, language and at most 20 declared attributes | `customers` | Recognize the customer, reply in their language and email them | On erasure; the audit trail keeps its entries without the identity. An anonymous visitor is deleted at the end of the session |
| Conversations | `conversations`, `messages` | Let the agent follow the chat, and show the history if it is on | When the conversation closes and any linked ticket holds its transcript, or when `expires_at` passes if history is on. Also on erasure |
| Agent runs and tool calls, with redacted arguments | `agent_runs`, `tool_calls` | Trace what the agents did | 30 days after the run ends, or on erasure |
| Exact arguments of an action, which can hold an address or an order | `pending_actions` | Run the action exactly as it was confirmed or approved | The arguments are cleared once the action runs, is rejected or expires. The row is deleted with its run |
| Tickets and files, which can hold sensitive documents such as a CV | `tickets`, `ticket_messages`, `attachments`, file storage | Let support follow and solve the customer's problem | 24 months after the ticket is solved. On erasure, the messages and files are deleted; the ticket keeps only its category, dates and statuses |
| Rating comments | `ratings` | Measure the quality of answers and support | On erasure |
| Visitor contact messages | `contact_requests` | Pass the message to staff | Once emailed to staff |
| Email recipients | `email_messages` | Track the delivery of emails | With their customer or ticket |
| Export archives | `privacy_requests`, file storage | Deliver a requested data export | When `archive_expires_at` passes |
| Staff identity and sign-ins | `staff_users`, `sessions`, `one_time_tokens`, `audit_log` | Sign staff in and record who did what | With the staff account; the name stays in `audit_log.actor_label` |

**Never stored:** Tool results and IP addresses.

## Security

### Access

| Who | Can do | Cannot do |
|---|---|---|
| Escale's application role | Read and write Escale's data, and add entries to `audit_log` | Update or delete entries in `audit_log`, or use superuser rights |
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
| Languages and emails use the `language_code` and `email_address` domains | One rule everywhere |
| Times are `timestamptz`, set by the application, without triggers | Business rules stay in TypeScript, where they are tested |
| Every foreign key states what deleting its target does, and has an index (except `updated_by` in the settings tables) | Privacy and retention deletes neither fail nor scan whole tables |
| Settings are typed columns in single-row tables | Each setting is constrained by the database |
| Only SQL migrations change the schema, applied at startup in one transaction under a lock | One source of truth, and one instance migrates at a time |
| A migration applied to an installed database is never edited | Installed databases upgrade safely |
