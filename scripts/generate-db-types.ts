/**
 * Writes the table types from a migrated database.
 * Usage: ESCALE_DATABASE_URL=postgres://… npm run generate:db
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { generate, getDialect } from 'kysely-codegen';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

const url = process.env['ESCALE_DATABASE_URL'];
if (!url) throw new Error('ESCALE_DATABASE_URL is required');

const root = resolve(import.meta.dirname, '..');
const domain = (file: string, type: string): string => `import('../../domain/${file}.ts').${type}`;

/** Closed lists and JSON documents, with the domain type each column holds. */
const columns: Record<string, string> = {
  'staff_users.role': domain('principal', 'Role'),
  'customers.attributes': domain('principal', 'CustomerAttributes'),
  'api_keys.scopes': `${domain('principal', 'ApiScope')}[]`,
  'one_time_tokens.purpose': `'setup' | 'invitation'`,
  'settings.captcha_provider': `${domain('settings', 'Settings')}['captchaProvider']`,
  'email_settings.smtp_tls': `${domain('settings', 'EmailSettings')}['smtpTls']`,
  'email_settings.dns_check': `${domain('settings', 'EmailDnsCheck')} | null`,
  'host_settings.token_algorithm': `${domain('settings', 'HostSettings')}['tokenAlgorithm']`,
  'host_settings.customer_attribute_schema': `${domain('settings', 'AttributeRule')}[]`,
  'theme_settings.colors': `${domain('settings', 'ThemeSettings')}['colors']`,
  'theme_settings.default_mode': `${domain('settings', 'ThemeSettings')}['defaultMode']`,
  'jobs.kind': domain('job', 'JobKind'),
  'llm_providers.kind': `'openai' | 'anthropic'`,
  'llm_providers.api_style': `'responses' | 'chat_completions' | null`,
  'llm_task_models.task': domain('ports/llm', 'LlmTask'),
  'tool_connectors.kind': `'http' | 'database'`,
  'data_policies.schema_snapshot': domain('data-policy', 'SchemaSnapshot'),
  'data_resources.scope': `${domain('data-policy', 'DataResource')}['scope']`,
  'data_resources.ownership_path': `${domain('data-policy', 'OwnershipHop')}[] | null`,
  'data_resources.operations': `${domain('data-policy', 'DataResource')}['operations']`,
  'data_resources.columns': `${domain('data-policy', 'PolicyColumn')}[]`,
  'tools.kind': domain('tool', 'ToolKind'),
  'tool_versions.audiences': `${domain('principal', 'Audience')}[]`,
  'tool_versions.roles': `${domain('principal', 'Role')}[]`,
  'tool_versions.risk': domain('tool', 'Risk'),
  'tool_versions.confirmation': domain('tool', 'Confirmation'),
  'tool_versions.confirmation_template': `${domain('tool', 'ToolSpec')}['confirmationTemplate']`,
  'tool_versions.input_schema': domain('json', 'JsonSchema'),
  'tool_versions.output_schema': `${domain('json', 'JsonSchema')} | null`,
  'tool_versions.bindings': `${domain('tool', 'Binding')}[]`,
  'tool_versions.ownership': `${domain('tool', 'OwnershipCheck')} | null`,
  'tool_versions.request_mapping': `${domain('tool', 'RequestMapping')} | null`,
  'tool_versions.database_operation': `${domain('data-policy', 'DatabaseOperation')} | null`,
  'knowledge_documents.status': domain('knowledge', 'DocumentStatus'),
  'knowledge_suggestions.status': `${domain('knowledge', 'KnowledgeSuggestion')}['status']`,
  'agent_profiles.audience': domain('principal', 'Audience'),
  'agent_profile_versions.handover_rules': `${domain('profile', 'HandoverRule')}[]`,
  'procedures.steps': `${domain('procedure', 'ProcedureStep')}[]`,
  'procedures.rules': `${domain('procedure', 'ProcedureRule')}[]`,
  'topics.status': `'suggested' | 'active' | 'merged' | 'dropped'`,
  'simulation_cases.audience': domain('principal', 'Audience'),
  'ticket_categories.labels': domain('language', 'Localized'),
  'tickets.status': domain('ticket', 'TicketStatus'),
  'tickets.channel': `${domain('ticket', 'Ticket')}['channel']`,
  'tickets.last_reply_by': `${domain('ticket', 'AuthorKind')} | null`,
  'tickets.solved_by': `${domain('ticket', 'Ticket')}['solvedBy']`,
  'agent_runs.status': domain('conversation', 'AgentRunStatus'),
  'ticket_messages.author_kind': domain('ticket', 'AuthorKind'),
  'ticket_messages.visibility': domain('ticket', 'MessageVisibility'),
  'ticket_messages.origin': domain('ticket', 'MessageOrigin'),
  'ticket_messages.ai_sources': `${domain('ticket', 'AnswerSource')}[] | null`,
  'ticket_events.kind': domain('ticket', 'TicketEventKind'),
  'ticket_events.actor_kind': domain('ticket', 'ActorKind'),
  'ticket_events.data': `Record<string, unknown>`,
  'attachments.scan_status': `'clean' | 'not_scanned'`,
  'pending_actions.status': domain('pending-action', 'PendingActionStatus'),
  'email_messages.status': `'queued' | 'sent' | 'failed'`,
  'webhook_endpoints.events': `${domain('events', 'WebhookEventName')}[]`,
  'webhook_deliveries.status': `'queued' | 'delivered' | 'failed'`,
  'privacy_requests.kind': `'export' | 'erasure'`,
  'privacy_requests.status': `'queued' | 'done' | 'failed'`,
};

const db = new Kysely<unknown>({
  dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url }) }),
});
try {
  const output = await generate({
    camelCase: true,
    db,
    dialect: getDialect('postgres'),
    overrides: { columns },
    typeMapping: { int8: 'number', date: 'string', jsonb: 'unknown' },
  });
  await writeFile(
    resolve(root, 'core/server/src/infra/postgres/db.d.ts'),
    output.replace(
      'This file was generated',
      'Generated by scripts/generate-db-types.ts. This file was generated',
    ),
  );
  console.log('Table types written');
} finally {
  await db.destroy();
}
