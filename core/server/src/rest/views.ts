import type { SettingsReader } from '../app/admin/settings-reader.ts';
import type { Attachment } from '../domain/attachment.ts';
import type { AgentRunSummary } from '../domain/conversation.ts';
import type { DataPolicy } from '../domain/data-policy.ts';
import type { KnowledgeDocument, KnowledgeSuggestion } from '../domain/knowledge.ts';
import type { AuditEntry, ToolCallView } from '../domain/ports/admin.ts';
import type {
  EmailMessage,
  WebhookDelivery,
  WebhookEndpoint,
} from '../domain/ports/communication.ts';
import type { ApiKey, Customer, StaffUser } from '../domain/ports/identity.ts';
import type { StoredLlmProvider } from '../domain/ports/llm-config.ts';
import type { PrivacyRequest } from '../domain/ports/privacy.ts';
import type { TicketView } from '../domain/ports/tickets.ts';
import type { ToolConnectorConfig } from '../domain/ports/tools.ts';
import type { AgentProfile } from '../domain/profile.ts';
import type { EmailSettings, HostSettings, Settings, ThemeSettings } from '../domain/settings.ts';
import type { SimulationCase } from '../domain/simulation.ts';
import type { TicketMessage } from '../domain/ticket.ts';
import { ticketLabel } from '../domain/ticket.ts';
import type { Tool, ToolDefinition, ToolSpec } from '../domain/tool.ts';
import type { Schemas } from './types.ts';

// Each view names the fields it gives: a new column never leaves the server by accident.

export function staffView(staff: StaffUser): Schemas['Staff'] {
  const { id, email, name, role, language, active, lastLoginAt, createdAt } = staff;
  return {
    ...{ id, email, name, role, language, active, lastLoginAt, createdAt },
    totpEnabled: staff.totpEnabledAt !== null,
    invited: staff.passwordHash === null,
  };
}

export function apiKeyView(key: ApiKey): Schemas['ApiKey'] {
  const { id, name, prefix, scopes, expiresAt, lastUsedAt, revokedAt, createdAt } = key;
  return { id, name, prefix, scopes, expiresAt, lastUsedAt, revokedAt, createdAt };
}

export function customerView(customer: Customer): Schemas['Customer'] {
  const { id, externalId, email, name, language, attributes, createdAt, lastSeenAt } = customer;
  return { id, externalId, email, name, language, attributes, createdAt, lastSeenAt };
}

/** Shows a ticket. The customer never gets the part of the staff. */
export function ticketView(
  ticket: TicketView,
  { ticketNumberPrefix }: Pick<Settings, 'ticketNumberPrefix'>,
  forStaff: boolean,
): Schemas['Ticket'] {
  const { id, number, status, subject, language, channel, previousTicketId, lastReplyBy } = ticket;
  const { categoryId, createdAt, updatedAt, solvedAt, closedAt } = ticket;
  const base = {
    ...{ id, number, status, subject, language, channel, previousTicketId, lastReplyBy },
    ...{ categoryId, createdAt, updatedAt, solvedAt, closedAt },
    label: ticketLabel(ticketNumberPrefix, number),
    category: ticket.categoryKey,
  };
  if (!forStaff) return base;
  const { assigneeId, assigneeName, topicId, summary, handoverReason, waitingSince } = ticket;
  const { firstResponseAt, solvedBy, pendingApprovals, customerId } = ticket;
  return {
    ...base,
    staff: {
      ...{ assigneeId, assigneeName, topicId, summary, handoverReason, waitingSince },
      ...{ firstResponseAt, solvedBy, pendingApprovals },
      overdue: ticket.overdueAlertedAt !== null && waitingSince !== null,
      customer: customerId
        ? { id: customerId, name: ticket.customerName, email: ticket.customerEmail }
        : null,
    },
  };
}

export async function ticketViewer(
  settings: SettingsReader,
  forStaff: boolean,
): Promise<(ticket: TicketView) => Schemas['Ticket']> {
  const current = await settings.current();
  return (ticket) => ticketView(ticket, current, forStaff);
}

export function messageView(message: TicketMessage, forStaff: boolean): Schemas['TicketMessage'] {
  return {
    id: message.id,
    author: message.authorKind,
    authorName: message.authorName ?? null,
    internal: message.visibility === 'internal',
    draft: message.origin === 'draft',
    origin: message.origin,
    body: message.body,
    aiGenerated: message.authorKind === 'ai_agent',
    sources: message.aiSources ?? [],
    ...(forStaff ? { runId: message.runId } : {}),
    createdAt: message.createdAt,
  };
}

export function attachmentView(attachment: Attachment): Schemas['Attachment'] {
  const { id, messageId, fileName, mediaType, sizeBytes, scanStatus, createdAt } = attachment;
  return { id, messageId, fileName, mediaType, sizeBytes, scanStatus, createdAt };
}

export function toolCallView(call: ToolCallView): Schemas['ToolCall'] {
  const { id, toolVersion, runId, principalKind, principalId, outcome, refusedBy } = call;
  const { durationMs, test, createdAt } = call;
  return {
    ...{ id, toolVersion, runId, principalKind, principalId, outcome, refusedBy },
    ...{ durationMs, test, createdAt },
    tool: call.toolName,
    actionId: call.pendingActionId,
    audience: call.audience as Schemas['Audience'],
    arguments: call.argumentsRedacted,
    hostStatus: call.connectorStatus,
  };
}

export function runView(run: AgentRunSummary, calls: ToolCallView[]): Schemas['AgentRun'] {
  const { id, profileVersionId, model, status, steps, inputTokens, outputTokens } = run;
  return {
    ...{ id, profileVersionId, model, status, steps, inputTokens, outputTokens },
    costMicros: run.costMicros,
    errorCode: run.errorCode,
    startedAt: new Date(run.startedAt),
    finishedAt: run.finishedAt === null ? null : new Date(run.finishedAt),
    calls: calls.map(toolCallView),
  };
}

export function auditView(entry: AuditEntry): Schemas['AuditEntry'] {
  const { id, actorKind, actorId, actorLabel, runId, action, targetKind, targetId } = entry;
  return {
    ...{ id, actorKind, actorId, actorLabel, runId, action, targetKind, targetId },
    changes: entry.changes ?? null,
    createdAt: entry.createdAt,
  };
}

export function connectorView(connector: ToolConnectorConfig): Schemas['Connector'] {
  const { id, name, kind, baseUrl, allowPrivateNetwork, credentialHeader } = connector;
  const { publishedPolicyId, timeoutMs, active, createdAt, updatedAt } = connector;
  return {
    ...{ id, name, kind, baseUrl, allowPrivateNetwork, credentialHeader },
    ...{ publishedPolicyId, timeoutMs, active, createdAt, updatedAt },
    hasCredential: connector.credentialEncrypted !== null,
    hasReadConnection: connector.readDatabaseUrlEncrypted !== null,
    hasWriteConnection: connector.writeDatabaseUrlEncrypted !== null,
  };
}

export function specView(spec: ToolSpec): Schemas['ToolSpec'] {
  const { title, description, audiences, roles, risk, confirmation, confirmationTemplate } = spec;
  const { inputSchema, outputSchema, bindings, ownership, outputFields, redactedFields } = spec;
  const { rateLimitPerMinute, requestMapping, databaseOperation, dataResourceId, sqlText } = spec;
  return {
    ...{ title, description, audiences, roles, risk, confirmation, confirmationTemplate },
    ...{ inputSchema, outputSchema, bindings, ownership, outputFields, redactedFields },
    ...{ rateLimitPerMinute, requestMapping, databaseOperation, dataResourceId, sqlText },
  };
}

export function toolView(tool: Tool, published?: ToolDefinition | null): Schemas['Tool'] {
  const { id, name, kind, connectorId, publishedVersionId, enabled, updatedAt } = tool;
  return {
    ...{ id, name, kind, connectorId, publishedVersionId, enabled, updatedAt },
    ...(published
      ? {
          published: {
            title: published.title,
            risk: published.risk,
            audiences: published.audiences,
            version: published.version,
          },
        }
      : published === null
        ? { published: null }
        : {}),
  };
}

export function policyView(policy: DataPolicy) {
  const { id, connectorId, version, customerTable, customerKeyColumn, resources } = policy;
  return {
    ...{ id, connectorId, version, customerTable, customerKeyColumn, resources },
    schema: policy.schemaSnapshot,
    createdAt: policy.createdAt,
    publishedAt: policy.publishedAt,
  };
}

export function agentView(profile: AgentProfile): Schemas['AgentVersion'] {
  const { id, audience, version, published, createdAt, publishedAt } = profile;
  const { name, systemPrompt, maxSteps, maxTokensPerTurn, handoverRules, toolIds } = profile;
  return {
    ...{ id, audience, version, published, createdAt, publishedAt },
    config: {
      ...{ name, systemPrompt, maxSteps, maxTokensPerTurn, handoverRules, toolIds },
      autonomousTicketCategories: profile.autonomousTicketCategories,
      collectionIds: profile.collectionIds,
      procedures: profile.procedures.map(({ name, trigger, enabled, steps, rules }) => ({
        ...{ name, trigger, enabled, steps, rules },
      })) as Schemas['Procedure'][],
    },
  };
}

export function simulationView(simulation: SimulationCase): Schemas['Simulation'] {
  const { id, createdAt, updatedAt, audience, name, transcript, persona } = simulation;
  return {
    ...{ id, createdAt, updatedAt },
    case: {
      ...{ audience, name, transcript, persona },
      recordedResults: simulation.recordedResults,
      customer: simulation.customer ?? null,
      expectations: simulation.expectations,
    },
  };
}

export function documentView(document: KnowledgeDocument): Schemas['Document'] {
  const { id, collectionId, externalRef, language, title, sourceUrl, status, tags } = document;
  const { publishedAt, createdAt, updatedAt } = document;
  return {
    ...{ id, collectionId, externalRef, language, title, sourceUrl, status, tags },
    ...{ publishedAt, createdAt, updatedAt },
    body: document.bodyMarkdown,
  };
}

export function suggestionView(suggestion: KnowledgeSuggestion): Schemas['Suggestion'] {
  const { id, sourceTicketId, sourceGapId, collectionId, language, title, status } = suggestion;
  return {
    ...{ id, sourceTicketId, sourceGapId, collectionId, language, title, status },
    body: suggestion.bodyMarkdown,
    piiFlagged: suggestion.piiFlagged,
    documentId: suggestion.documentId,
    createdAt: suggestion.createdAt,
  };
}

/** Variables that set some fields of an area, which the admin app then shows as fixed. */
type ManagedFields = Readonly<Record<string, string>>;

export function generalView(
  settings: Settings,
  managedFields: ManagedFields,
): Schemas['GeneralSettings'] {
  const { captchaSecretEncrypted, ...visible } = settings;
  return { ...visible, hasCaptchaSecret: captchaSecretEncrypted !== null, managedFields };
}

export function emailSettingsView(
  settings: EmailSettings,
  driver: 'smtp' | 'http',
  managedFields: ManagedFields,
): Schemas['EmailSettings'] {
  const { smtpPasswordEncrypted, ...visible } = settings;
  return { ...visible, driver, hasSmtpPassword: smtpPasswordEncrypted !== null, managedFields };
}

export function hostView(
  settings: HostSettings,
  managedFields: ManagedFields,
): Schemas['HostSettings'] {
  const { tokenSecretEncrypted, customerAttributeSchema, ...visible } = settings;
  return {
    ...visible,
    customerAttributes: customerAttributeSchema,
    hasTokenSecret: tokenSecretEncrypted !== null,
    managedFields,
  };
}

export function themeView({ logoStorageKey, ...theme }: ThemeSettings): Schemas['Theme'] {
  return { ...theme, hasLogo: logoStorageKey !== null };
}

export function providerView(provider: StoredLlmProvider): Schemas['LlmProvider'] {
  const { id, name, kind, baseUrl, apiStyle, dpaUrl, capabilities, testedAt } = provider;
  return {
    ...{ id, name, kind, baseUrl, apiStyle, dpaUrl, capabilities, testedAt },
    hasApiKey: provider.apiKeyEncrypted !== null,
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt,
  };
}

export function webhookView(webhook: WebhookEndpoint): Schemas['Webhook'] {
  const { id, url, events, active, createdAt, updatedAt } = webhook;
  return { id, url, events, active, createdAt, updatedAt };
}

export function deliveryView(delivery: WebhookDelivery): Schemas['WebhookDelivery'] {
  const { endpointId: _endpoint, ...visible } = delivery;
  return visible;
}

/** Shows an email without its address: the log links to the customer or the staff member. */
export function emailView(email: EmailMessage): Schemas['EmailLogEntry'] {
  const { id, kind, status, recipientCustomerId, recipientStaffId, language, ticketId } = email;
  const { attempts, lastError, createdAt, sentAt } = email;
  return {
    ...{ id, kind, status, recipientCustomerId, recipientStaffId, language, ticketId },
    ...{ attempts, lastError, createdAt, sentAt },
  };
}

export function privacyView(request: PrivacyRequest): Schemas['PrivacyRequest'] {
  const { id, kind, status, archiveExpiresAt, createdAt, completedAt } = request;
  return { id, kind, status, archiveExpiresAt, createdAt, completedAt };
}
