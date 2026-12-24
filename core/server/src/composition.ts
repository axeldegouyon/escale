import type { Hono } from 'hono';
import { InsightService } from './app/admin/insight-service.ts';
import { ReportService } from './app/admin/report-service.ts';
import { SettingsReader } from './app/admin/settings-reader.ts';
import { SettingsService } from './app/admin/settings-service.ts';
import { ActionDecisionService } from './app/agents/action-decision-service.ts';
import { AgentRunner } from './app/agents/agent-runner.ts';
import { AgentService } from './app/agents/agent-service.ts';
import { ContextBuilder } from './app/agents/context-builder.ts';
import { ConversationService } from './app/agents/conversation-service.ts';
import { AgentProfileService } from './app/agents/profile-service.ts';
import { SimulationService } from './app/agents/simulation-service.ts';
import { TicketAgentService } from './app/agents/ticket-agent-service.ts';
import { LiveUpdateService } from './app/events/live-update-service.ts';
import { NotificationService } from './app/events/notification-service.ts';
import { WebhookService } from './app/events/webhook-service.ts';
import { AttachmentService } from './app/files/attachment-service.ts';
import { AuthService } from './app/identity/auth-service.ts';
import { CustomerIdentityService } from './app/identity/customer-identity-service.ts';
import { StaffService } from './app/identity/staff-service.ts';
import { JobRunner, type JobHandler } from './app/jobs/job-runner.ts';
import { KnowledgeService } from './app/knowledge/knowledge-service.ts';
import { SuggestionService } from './app/knowledge/suggestion-service.ts';
import { ModelRouter, type ModelChoice } from './app/llm/model-router.ts';
import { PrivacyService } from './app/privacy/privacy-service.ts';
import { RetentionService } from './app/privacy/retention-service.ts';
import { RequestClassifier } from './app/procedures/request-classifier.ts';
import { HandoverService } from './app/tickets/handover-service.ts';
import { TicketDeadlineService } from './app/tickets/ticket-deadline-service.ts';
import { TicketService } from './app/tickets/ticket-service.ts';
import { ActionService } from './app/tools/action-service.ts';
import { AuditService } from './app/tools/audit-service.ts';
import { adminTools } from './app/tools/builtin/admin-tools.ts';
import { BuiltinConnector } from './app/tools/builtin/builtin-connector.ts';
import { draftTools } from './app/tools/builtin/draft-tools.ts';
import { supportTools } from './app/tools/builtin/support-tools.ts';
import { DataPolicyService } from './app/tools/data-policy-service.ts';
import { JsonSchemas } from './app/tools/json-schemas.ts';
import { OutputPolicy, OwnershipPolicy } from './app/tools/policies/after.ts';
import {
  BindingPolicy,
  ConfirmationPolicy,
  LimitPolicy,
  ProcedurePolicy,
  SchemaPolicy,
  VisibilityPolicy,
} from './app/tools/policies/before.ts';
import { RuleEvaluator } from './app/tools/rule-evaluator.ts';
import { ToolGateway } from './app/tools/tool-gateway.ts';
import { ToolService } from './app/tools/tool-service.ts';
import type { Config } from './config/config.ts';
import type { JobKind } from './domain/job.ts';
import type { Clock, Logger } from './domain/ports/platform.ts';
import type { ToolConnector } from './domain/ports/tools.ts';
import { RateLimiter } from './domain/rate-limiter.ts';
import type { ToolKind } from './domain/tool.ts';
import { HttpCaptchaVerifier } from './infra/captcha/http-captcha-verifier.ts';
import { SystemClock } from './infra/clock/system-clock.ts';
import { DatabaseConnector } from './infra/connectors/database-connector.ts';
import { HttpConnector } from './infra/connectors/http-connector.ts';
import { JwtPrincipalAssertions } from './infra/connectors/principal-assertions.ts';
import { PgSchemaIntrospector } from './infra/connectors/schema-introspector.ts';
import { savedQueryProblem } from './infra/connectors/sql-builder.ts';
import { HmacAccessTokens } from './infra/crypto/access-tokens.ts';
import { JwtHostTokenVerifier } from './infra/crypto/host-token-verifier.ts';
import { Argon2idHasher } from './infra/crypto/password-hasher.ts';
import { AesGcmSecretBox } from './infra/crypto/secret-box.ts';
import { DnsEmailChecker } from './infra/email/dns-checker.ts';
import { createEmailSender } from './infra/email/create-email-sender.ts';
import { ClamAvScanner } from './infra/files/clamav-scanner.ts';
import { createFileStorage } from './infra/files/create-file-storage.ts';
import { EncryptingFileStorage } from './infra/files/encrypting-file-storage.ts';
import { llmProviderFactory } from './infra/llm/create-llm-provider.ts';
import { FallbackProvider, MeteringProvider, RedactingProvider } from './infra/llm/decorators.ts';
import {
  PgAuditLog,
  PgCounterRepository,
  PgSettingsRepository,
} from './infra/postgres/admin-repositories.ts';
import {
  PgProfileRepository,
  PgSimulationRepository,
  PgTopicRepository,
} from './infra/postgres/agent-repositories.ts';
import { PgAttachmentRepository } from './infra/postgres/attachment-repository.ts';
import {
  PgEmailRepository,
  PgWebhookRepository,
} from './infra/postgres/communication-repositories.ts';
import { Database } from './infra/postgres/database.ts';
import {
  PgApiKeyRepository,
  PgCustomerRepository,
  PgOneTimeTokenRepository,
  PgSessionRepository,
  PgStaffRepository,
} from './infra/postgres/identity-repositories.ts';
import { PgJobQueue } from './infra/postgres/job-queue.ts';
import { PgKnowledgeRepository } from './infra/postgres/knowledge-repository.ts';
import { PgLlmConfigRepository } from './infra/postgres/llm-repository.ts';
import { migrate } from './infra/postgres/migrations.ts';
import { PgNotifyBroker } from './infra/postgres/notify-broker.ts';
import { PgOutboxPublisher } from './infra/postgres/outbox-publisher.ts';
import { PgPrivacyRepository } from './infra/postgres/privacy-repository.ts';
import { PgReportRepository } from './infra/postgres/report-repository.ts';
import { PgSearchIndex } from './infra/postgres/search-index.ts';
import { reencryptSecrets } from './infra/postgres/secret-reencryption.ts';
import { PgTicketRepository } from './infra/postgres/ticket-repository.ts';
import {
  PgConnectorRepository,
  PgDataPolicyRepository,
  PgPendingActionRepository,
  PgToolRepository,
} from './infra/postgres/tool-repositories.ts';
import { EnvironmentSettings } from './infra/settings/environment-settings.ts';
import { HttpWebhookSender } from './infra/webhooks/http-webhook-sender.ts';
import { McpEndpoint } from './mcp/mcp-endpoint.ts';
import { Contract } from './rest/contract.ts';
import { agentHandlers } from './rest/handlers/agent-handlers.ts';
import { chatHandlers } from './rest/handlers/chat-handlers.ts';
import { knowledgeHandlers } from './rest/handlers/knowledge-handlers.ts';
import { publicHandlers } from './rest/handlers/public-handlers.ts';
import { reportHandlers } from './rest/handlers/report-handlers.ts';
import { sessionHandlers } from './rest/handlers/session-handlers.ts';
import { settingsHandlers } from './rest/handlers/settings-handlers.ts';
import { staffHandlers } from './rest/handlers/staff-handlers.ts';
import { ticketHandlers } from './rest/handlers/ticket-handlers.ts';
import { toolHandlers } from './rest/handlers/tool-handlers.ts';
import { createRouter } from './rest/router.ts';

const MIGRATIONS = new URL('../migrations/', import.meta.url).pathname;

/** The whole server, built but not started. */
export interface Application {
  router: Hono<never>;
  jobs: JobRunner;
  staff: StaffService;
  /** Prepares the database and the built-in content, then opens the live updates. */
  prepare(): Promise<void>;
  /** Ends the followed pages, so that the HTTP server can close. */
  endStreams(): void;
  /** Closes every connection. */
  close(): Promise<void>;
}

/**
 * Builds the application from its configuration: the one place that knows every class.
 * @param clock replaced by the tests that need to travel in time.
 */
export function createApplication(
  config: Config,
  logger: Logger,
  clock: Clock = new SystemClock(),
): Application {
  // Platform
  const tx = new Database(config.databaseUrl, config.databasePool, (error) => {
    logger.warn('database connection lost', { reason: error.message });
  });
  const box = new AesGcmSecretBox(config.masterKey, config.previousMasterKey);
  const jobs = new PgJobQueue(tx, clock);
  const broker = new PgNotifyBroker(tx, config.databaseUrl, logger);
  const events = new PgOutboxPublisher(jobs, broker);
  const limiter = new RateLimiter(clock);
  const files = createFileStorage(config.files);
  const storage = new EncryptingFileStorage(files, box);

  // Repositories
  const settingsRows = new EnvironmentSettings(
    new PgSettingsRepository(tx),
    config.managedSettings,
    box,
  );
  const counters = new PgCounterRepository(tx, clock);
  const staffRows = new PgStaffRepository(tx);
  const customers = new PgCustomerRepository(tx);
  const sessions = new PgSessionRepository(tx);
  const apiKeys = new PgApiKeyRepository(tx);
  const oneTimeTokens = new PgOneTimeTokenRepository(tx);
  const ticketRows = new PgTicketRepository(tx);
  const attachmentRows = new PgAttachmentRepository(tx);
  const knowledgeRows = new PgKnowledgeRepository(tx);
  const llmConfig = new PgLlmConfigRepository(tx, clock);
  const profileRows = new PgProfileRepository(tx);
  const topics = new PgTopicRepository(tx);
  const connectorRows = new PgConnectorRepository(tx);
  const policyRows = new PgDataPolicyRepository(tx);
  const toolRows = new PgToolRepository(tx);
  const privacyRows = new PgPrivacyRepository(tx);

  // Settings, identity and models
  const settings = new SettingsReader(settingsRows, clock);
  const audit = new AuditService(new PgAuditLog(tx), clock);
  const settingsService = new SettingsService(
    {
      ...{ settings: settingsRows, reader: settings, files, box, audit, tx, clock },
      dns: new DnsEmailChecker(),
    },
    { logoMaxBytes: config.logoMaxBytes },
  );
  const accessTokens = new HmacAccessTokens(config.masterKey, clock);
  const auth = new AuthService(
    {
      ...{ staff: staffRows, customers, sessions, apiKeys, oneTimeTokens },
      ...{ tokens: accessTokens, box, settings, audit, tx, clock },
      hasher: new Argon2idHasher(),
    },
    config.identity,
  );
  const staff = new StaffService(
    { staff: staffRows, sessions, oneTimeTokens, settings, audit, tx, clock },
    config.identity,
  );
  const identity = new CustomerIdentityService({
    ...{ customers, settings: settingsRows, auth, tokens: accessTokens, box, clock },
    verifier: new JwtHostTokenVerifier(clock),
    captcha: new HttpCaptchaVerifier(logger),
  });
  const createAdapter = llmProviderFactory(config.llm);
  const metered = (choice: ModelChoice) =>
    new MeteringProvider(
      createAdapter(choice.provider, choice.model),
      choice.provider.name,
      choice.model,
      choice.prices,
      {
        record: ({ usage, ...entry }) =>
          llmConfig.addUsage({
            ...entry,
            task: choice.task,
            calls: 1,
            failedCalls: usage ? 0 : 1,
            inputTokens: usage?.inputTokens ?? 0,
            outputTokens: usage?.outputTokens ?? 0,
            costMicros: usage?.costMicros ?? 0,
          }),
      },
    );
  const models = new ModelRouter({
    ...{ config: llmConfig, adapter: createAdapter, counters, settings, events, audit },
    ...{ tx, box, clock, logger },
    compose: (main, fallback) =>
      new RedactingProvider(
        new FallbackProvider(
          metered(main),
          fallback ? metered(fallback) : null,
          config.llm.tries,
          logger,
        ),
      ),
  });

  // Tickets, knowledge and notifications
  const attachments = new AttachmentService(
    {
      ...{ attachments: attachmentRows, tickets: ticketRows, storage, settings, box, jobs },
      ...{ tx, clock, logger },
      scanner: config.clamav ? new ClamAvScanner(config.clamav.host, config.clamav.port) : null,
    },
    { linkMinutes: config.fileLinkMinutes },
  );
  const tickets = new TicketService({
    ...{ tickets: ticketRows, staff: staffRows, attachments, settings, counters, events },
    ...{ jobs, audit, tx, clock },
  });
  const knowledge = new KnowledgeService(
    {
      ...{ knowledge: knowledgeRows, models, settings, jobs, audit, tx, clock, logger },
      index: new PgSearchIndex(tx, config.knowledge.minSimilarity),
    },
    config.knowledge,
  );
  const notifications = new NotificationService(
    {
      ...{ settings: settingsRows, staff: staffRows, customers, tickets: ticketRows, events },
      ...{ jobs, tx, clock, logger },
      emails: new PgEmailRepository(tx),
      sender: createEmailSender(config.email, settingsRows, box, clock),
    },
    { ...config.limits, groupingMinutes: config.emailGroupingMinutes },
  );
  const webhookSender = new HttpWebhookSender(config.webhooksPrivateNetwork);
  const webhooks = new WebhookService({
    ...{ sender: webhookSender, jobs, box, audit, tx, clock },
    webhooks: new PgWebhookRepository(tx),
  });
  const handover = new HandoverService(tickets, models, counters, logger);

  // Tools
  const schemas = new JsonSchemas();
  const actions = new ActionService(
    {
      ...{ tx, jobs, box, settings, audit, events, clock },
      actions: new PgPendingActionRepository(tx),
    },
    { approvalDays: config.approvalDays },
  );
  const builtins = new BuiltinConnector();
  const http = new HttpConnector(
    connectorRows,
    new JwtPrincipalAssertions(box, clock),
    box,
    logger,
  );
  const database = new DatabaseConnector(
    connectorRows,
    policyRows,
    box,
    logger,
    config.hostDatabase,
  );
  const gateway = new ToolGateway({
    ...{ tools: toolRows, actions, audit, counters, box, clock, logger },
    // The order is the security of the pipeline: who, for whom, with what, how often, by which rules
    policies: [
      new VisibilityPolicy(),
      new BindingPolicy(),
      new SchemaPolicy(schemas),
      new LimitPolicy(limiter, config.limits.toolCallsPerMinute),
      new ProcedurePolicy(new RuleEvaluator(), clock),
      new ConfirmationPolicy(),
      new OwnershipPolicy(),
      new OutputPolicy(schemas),
    ],
    connectors: new Map<ToolKind, ToolConnector>([
      ['builtin', builtins],
      ['http', http],
      ['database', database],
    ]),
  });
  const tools = new ToolService({
    ...{ tools: toolRows, connectors: connectorRows, policies: policyRows, schemas, box },
    ...{ audit, tx, clock },
    queryProblem: savedQueryProblem,
  });
  const policies = new DataPolicyService({
    ...{ connectors: connectorRows, policies: policyRows, tools: toolRows, audit },
    ...{ tx, clock, logger },
    schemas: new PgSchemaIntrospector(box),
  });

  // Agents
  const context = new ContextBuilder();
  const agents = new AgentService(
    {
      ...{ context, profiles: profileRows, topics, ticketRows, tickets, handover, attachments },
      ...{ models, settings, settingsRows, counters, clock, logger },
      runner: new AgentRunner({ gateway, context, clock, logger }, config.agent),
      classifier: new RequestClassifier(models, logger),
    },
    config.agent,
  );
  const simulations = new SimulationService({
    ...{ profiles: profileRows, agents, models, audit, clock },
    simulations: new PgSimulationRepository(tx),
  });
  const profiles = new AgentProfileService({
    ...{ profiles: profileRows, simulations, tools: toolRows, knowledge: knowledgeRows },
    ...{ tickets: ticketRows, audit, tx, clock },
  });
  const decisions = new ActionDecisionService({
    ...{ actions, gateway, tickets, auth, staff: staffRows, customers, apiKeys, counters, tx },
  });
  const conversations = new ConversationService(
    {
      ...{ agents, gateway, profiles: profileRows, decisions, handover, tickets, ticketRows },
      ...{ customers: identity, attachments, settings, counters, events, box, tx, clock },
    },
    { maxMessages: config.agent.conversationMaxMessages },
  );
  const ticketAgent = new TicketAgentService({
    ...{ agents, profiles: profileRows, tickets, ticketRows, customers, actions, decisions },
    ...{ models, jobs, clock, logger },
  });

  // Administration
  const reports = new ReportService(counters, new PgReportRepository(tx), knowledge);
  const insights = new InsightService({
    ...{ topics, tickets: ticketRows, ticketService: tickets, counters, reports, models },
    ...{ audit, tx, clock, logger },
  });
  const privacy = new PrivacyService(
    {
      ...{ privacy: privacyRows, customers, tickets: ticketRows, attachmentRows, attachments },
      ...{ storage, jobs, audit, tx, clock },
    },
    { exportDays: config.exportDays },
  );
  const suggestions = new SuggestionService({
    ...{ knowledge: knowledgeRows, search: knowledge, tickets: ticketRows, models, clock, logger },
  });
  const retention = new RetentionService(
    {
      ...{ retention: privacyRows, tickets: ticketRows, attachmentRows, attachments, settings },
      ...{ jobs, clock, logger },
      tasks: [
        { name: 'privacy archives', run: () => privacy.deleteExpiredArchives() },
        { name: 'data policies', run: () => policies.checkSchemas() },
        { name: 'knowledge suggestions', run: () => suggestions.suggest() },
        { name: 'topics', run: () => insights.suggest() },
      ],
    },
    { nightHour: config.nightHour, detailsDays: config.detailsRetentionDays },
  );
  builtins.register([
    ...supportTools({ tickets, handover, knowledge, notifications, customers }),
    ...adminTools({
      ...{ tickets, actions, decisions, audit, staff, customers, knowledge, reports },
      ...{ insights, models, notifications },
    }),
    ...draftTools({
      ...{ tools, policies, profiles, knowledge, settings: settingsService, reader: settings },
    }),
  ]);

  // Entry points
  const deadlines = new TicketDeadlineService(tickets);
  const handlers = new Map<JobKind, JobHandler>([
    ['email.event', notifications],
    ['email.send', notifications],
    ['email.ticket_reply', notifications],
    ['webhook.event', webhooks],
    ['webhook.deliver', webhooks],
    ['action.expire', actions],
    ['ticket.autosolve', deadlines],
    ['ticket.close', deadlines],
    ['ticket.overdue', deadlines],
    ['agent.ticket', ticketAgent],
    ['attachment.expire', attachments],
    ['knowledge.embed', knowledge],
    ['knowledge.reindex', knowledge],
    ['privacy.run', privacy],
    ['nightly', retention],
  ]);
  const contract = new Contract();
  const mcp = new McpEndpoint({
    ...{ gateway, actions, settings, logger, version: contract.version },
  });
  const shutdown = new AbortController();
  const router = createRouter({
    ...{ contract, auth, settings, limiter, logger, config, shutdown: shutdown.signal },
    mcp: (request, principal) => mcp.handle(request, principal),
    ready: () => tx.ping(),
    handlers: {
      ...publicHandlers({
        ...{ apiVersion: contract.version, reader: settings, settings: settingsService },
        ...{ tickets, attachments, identity, notifications },
        passwordMinLength: config.identity.passwordMinLength,
      }),
      ...sessionHandlers({ auth, identity, staff, settings }),
      ...staffHandlers({ auth, staff }),
      ...chatHandlers({ conversations, actions, decisions }),
      ...ticketHandlers({
        ...{ tickets, agent: ticketAgent, attachments, audit, identity, customers, settings },
        live: new LiveUpdateService(broker, tickets),
      }),
      ...toolHandlers({ tools, policies, gateway, identity, audit }),
      ...agentHandlers({ profiles, simulations }),
      ...knowledgeHandlers(knowledge),
      ...settingsHandlers({
        ...{ settings: settingsService, notifications, models, webhooks, managed: settingsRows },
        emailDriver: config.email.driver,
      }),
      ...reportHandlers({ reports, insights, models, audit, privacy }),
    },
  });

  return {
    router: router as unknown as Hono<never>,
    jobs: new JobRunner(jobs, handlers, logger),
    staff,
    async prepare() {
      const applied = await migrate(tx.pool, MIGRATIONS);
      if (applied.length > 0) logger.info('database migrated', { migrations: applied });
      if (config.previousMasterKey) await reencryptSecrets(tx, box, logger);
      const origin = config.initialWebUrl;
      const corsAllowedOrigins = origin ? [origin] : [];
      await settingsRows.ensure({ publicBaseUrl: origin, corsAllowedOrigins }, clock.now());
      await tools.syncBuiltins(builtins.list());
      await profiles.ensureDefaults();
      await retention.schedule();
      await broker.start();
    },
    endStreams: () => shutdown.abort(),
    async close() {
      await Promise.all([http.close(), database.close(), webhookSender.close(), broker.stop()]);
      await tx.close();
    },
  };
}
