import { conflict, invalid, notFound } from '../../../domain/errors.ts';
import type { JsonObject, JsonSchema } from '../../../domain/json.ts';
import type { ConnectorCall } from '../../../domain/ports/tools.ts';
import { AUDIENCES, CLAIMS, ROLES, type Audience, type Role } from '../../../domain/principal.ts';
import type { ProcedureInput, ProcedureRule } from '../../../domain/procedure.ts';
import type { AgentProfile, AgentProfileInput } from '../../../domain/profile.ts';
import { COMPARISONS, type Comparison, type Condition } from '../../../domain/rules.ts';
import {
  CONFIRMATIONS,
  RISKS,
  type Confirmation,
  type MappedValue,
  type Risk,
  type ToolSpec,
} from '../../../domain/tool.ts';
import type { SettingsReader } from '../../admin/settings-reader.ts';
import type { AgentProfileService } from '../../agents/profile-service.ts';
import type { SettingsService } from '../../admin/settings-service.ts';
import type { KnowledgeService } from '../../knowledge/knowledge-service.ts';
import { auditActor } from '../audit-service.ts';
import type { DataPolicyService } from '../data-policy-service.ts';
import type { ToolService } from '../tool-service.ts';
import { staffOf, text } from './admin-tools.ts';
import { builtinSpec, type BuiltinTool } from './builtin-connector.ts';

const list = (items: JsonObject, maxItems: number, description?: string): JsonObject => ({
  type: 'array',
  maxItems,
  items,
  ...(description ? { description } : {}),
});
const names = (values: readonly string[]): JsonObject => ({ type: 'string', enum: [...values] });
const object = (properties: JsonObject, optional: string[] = []): JsonObject => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter((name) => !optional.includes(name)),
  additionalProperties: false,
});
const VALUE: JsonObject = { type: ['string', 'number', 'boolean', 'array'], items: {} };

/** Settings the agent may propose; the ones that carry security stay out of its reach. */
const PROPOSABLE = [
  'instanceName',
  'defaultLanguage',
  'ticketWaitingAutosolveDays',
  'ticketReopenDays',
  'ticketOverdueHours',
  'conversationAutocloseHours',
  'actionTtlMinutes',
  'ticketRetentionMonths',
  'attachmentsToAi',
  'llmMonthlyBudgetMicros',
] as const;

interface Dependencies {
  tools: ToolService;
  policies: DataPolicyService;
  profiles: AgentProfileService;
  knowledge: KnowledgeService;
  settings: SettingsService;
  reader: SettingsReader;
}

/**
 * Builds the tools that prepare a change of configuration. Each one saves a draft and gives the
 * link of its review screen: none of them publishes, so a person always decides.
 */
export function draftTools(services: Dependencies): BuiltinTool[] {
  const { tools, policies, profiles, knowledge, settings, reader } = services;

  /** Gives the review link of a draft, which the agent passes on. */
  const link = async (path: string): Promise<string> => {
    const { publicBaseUrl } = await reader.current();
    return `${publicBaseUrl ?? ''}/admin/#${path}`;
  };
  const draftSpec = (
    spec: Pick<ToolSpec, 'title' | 'description'> & { input: JsonObject; optional?: string[] },
  ): ToolSpec =>
    builtinSpec({
      ...spec,
      audiences: ['admin'],
      roles: ['admin'],
      risk: 'write',
      card: {
        en: { title: spec.title, body: 'Save this draft. A person will review it.' },
        fr: { title: spec.title, body: 'Enregistrer ce brouillon. Une personne le vérifiera.' },
      },
    });
  /** The newest version, so that several drafts in a row add up. */
  const newest = async (audience: Audience): Promise<AgentProfile> => {
    const [version] = await profiles.versions(audience);
    if (!version) throw notFound('Agent');
    return version;
  };
  const connectorOf = async (name: string) => {
    const connectors = await tools.listConnectors();
    const connector = connectors.find((item) => item.name.toLowerCase() === name.toLowerCase());
    if (!connector) {
      const known = connectors.map((item) => item.name).join(', ') || 'none';
      throw invalid('connector', `Unknown connector. The known ones: ${known}`);
    }
    return connector;
  };
  const saveProfile = async (
    call: ConnectorCall,
    audience: Audience,
    input: AgentProfileInput,
  ): Promise<unknown> => {
    const draft = await profiles.saveDraft(auditActor(staffOf(call)), audience, input);
    return {
      version: draft.version,
      review: await link(`/agents/${audience}?version=${draft.id}`),
    };
  };

  return [
    {
      name: 'list_configured_tools',
      spec: builtinSpec({
        title: 'Read the tools',
        description: 'Lists the tools of the agents, and the connections to the host app.',
        audiences: ['admin'],
        roles: ['admin'],
      }),
      async run() {
        const [all, connectors] = await Promise.all([tools.list(), tools.listConnectors()]);
        return {
          connectors: connectors.map(({ name, kind, active }) => ({ name, kind, active })),
          tools: all
            .filter((tool) => tool.kind !== 'builtin')
            .map((tool) => ({
              name: tool.name,
              kind: tool.kind,
              enabled: tool.enabled,
              published: tool.publishedVersionId !== null,
            })),
        };
      },
    },
    {
      name: 'get_configured_tool',
      spec: builtinSpec({
        title: 'Read a tool',
        description: 'Reads the versions of a tool, with its policy.',
        audiences: ['admin'],
        roles: ['admin'],
        input: { name: text('Name', 64) },
      }),
      async run({ args }) {
        const tool = await tools.findByName(args['name'] as string);
        if (!tool) throw notFound('Tool');
        const { versions } = await tools.get(tool.id);
        const published = versions.find((version) => version.id === tool.publishedVersionId);
        return { published: published ?? null, newest: versions[0] ?? null };
      },
    },
    {
      name: 'get_agent',
      spec: builtinSpec({
        title: 'Read an agent',
        description:
          'Reads the newest version of an agent: its instructions, limits and procedures.',
        audiences: ['admin'],
        roles: ['admin'],
        input: { audience: names(AUDIENCES) },
      }),
      async run({ args }) {
        const version = await newest(args['audience'] as Audience);
        const byId = new Map((await tools.list()).map((tool) => [tool.id, tool.name]));
        return {
          version: version.version,
          published: version.published,
          name: version.name,
          instructions: version.systemPrompt,
          max_steps: version.maxSteps,
          handover_rules: version.handoverRules,
          autonomous_ticket_categories: version.autonomousTicketCategories,
          tools: version.toolIds.map((id) => byId.get(id)),
          procedures: version.procedures.map(({ id: _id, position: _position, ...rest }) => rest),
        };
      },
    },
    {
      name: 'get_settings',
      spec: builtinSpec({
        title: 'Read the settings',
        description: 'Reads the general settings of Escale, without any secret.',
        audiences: ['admin'],
        roles: ['admin'],
      }),
      async run() {
        const { captchaSecretEncrypted: _secret, ...general } = await settings.general();
        return general;
      },
    },
    {
      name: 'draft_document',
      spec: draftSpec({
        title: 'Draft a help article',
        description:
          'Saves a help article as a draft and gives its review link. Write it only from facts you were given.',
        input: {
          collection: text(
            'Collection',
            100,
            'Name of the collection; the first one when left out',
          ),
          language: text('Language', 10, 'Code such as en or fr'),
          title: text('Title', 300),
          body: text('Article', 50_000, 'Markdown'),
        },
        optional: ['collection'],
      }),
      async run(call) {
        const { args } = call;
        const collections = await knowledge.collections();
        const wanted = (args['collection'] as string | undefined)?.toLowerCase();
        const collection = wanted
          ? collections.find((item) => item.name.toLowerCase() === wanted)
          : collections[0];
        if (!collection) throw notFound('Collection');
        const [document] = await knowledge.import(auditActor(staffOf(call)), [
          {
            collectionId: collection.id,
            language: args['language'] as string,
            title: args['title'] as string,
            body: args['body'] as string,
            status: 'draft',
          },
        ]);
        return { review: await link(`/knowledge/documents/${document!.id}`) };
      },
    },
    {
      name: 'draft_tool',
      spec: draftSpec({
        title: 'Draft a tool',
        description: `Saves a tool that calls the API of the host app, or that runs in its page, as a
draft and gives its review link. A tool on the customer's data needs a binding (a parameter filled by
Escale with customer.external_id, usually) or an ownership check. outputs lists the fields the agent
may read, as JSON Pointers such as /status or /items/*/name.`,
        input: {
          name: text('Name', 64, 'Lowercase letters, digits and _'),
          kind: names(['http', 'client']),
          connector: text('Connector', 100, 'Name of the HTTP connector; not for a client tool'),
          title: text('Title', 100),
          description: text('Description', 2_000, 'When and how the agent uses it'),
          audiences: { ...list(names(AUDIENCES), 3), minItems: 1 },
          roles: list(names(ROLES), 2, 'For an admin tool: who may use it'),
          risk: names(RISKS),
          confirmation: names(CONFIRMATIONS),
          parameters: list(
            object(
              {
                name: text('Name', 64),
                type: names(['string', 'integer', 'number', 'boolean']),
                description: text('Description', 500),
                required: { type: 'boolean' },
                enum: list({ type: 'string', maxLength: 200 }, 100),
              },
              ['enum'],
            ),
            30,
          ),
          method: names(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
          path: text('Path', 500, 'Below the base URL, with {parameter} where one goes'),
          query: list({ type: 'string', maxLength: 64 }, 30, 'Parameters sent in the query'),
          body: list({ type: 'string', maxLength: 64 }, 30, 'Parameters sent in the JSON body'),
          bindings: list(object({ parameter: text('Parameter', 64), claim: names(CLAIMS) }), 5),
          ownership: object({ pointer: text('Field', 200), claim: names(CLAIMS) }),
          outputs: list({ type: 'string', maxLength: 200 }, 100),
          card_title: text('Card title', 200),
          card_body: text('Card text', 1_000, 'May hold {parameter}'),
        },
        optional: [
          'connector',
          'roles',
          'method',
          'path',
          'query',
          'body',
          'bindings',
          'ownership',
          'outputs',
          'card_title',
          'card_body',
        ],
      }),
      async run(call) {
        const { args } = call;
        const kind = args['kind'] as 'http' | 'client';
        const isHttp = kind === 'http';
        if (isHttp && !args['connector']) throw invalid('connector', 'An HTTP tool needs one');
        const connector = isHttp ? await connectorOf(args['connector'] as string) : null;
        const actor = auditActor(staffOf(call));
        const draft = await tools.saveDraft(actor, {
          name: args['name'] as string,
          kind,
          connectorId: connector?.id ?? null,
          spec: specOf(args, isHttp),
        });
        return {
          version: draft.version,
          to_fix_before_publishing: tools.problemsOf(draft.name, kind, draft),
          review: await link(`/tools/${draft.toolId}?version=${draft.id}`),
        };
      },
    },
    {
      name: 'draft_agent',
      spec: draftSpec({
        title: 'Draft a change to an agent',
        description:
          'Saves a new version of an agent as a draft, with only the given fields changed, and gives its review link.',
        input: {
          audience: names(AUDIENCES),
          name: text('Name', 100),
          instructions: text('Instructions', 20_000, 'The full new text, not only the change'),
          add_tools: list({ type: 'string', maxLength: 64 }, 50),
          remove_tools: list({ type: 'string', maxLength: 64 }, 50),
          handover_keywords: list({ type: 'string', maxLength: 100 }, 50),
          autonomous_ticket_categories: list({ type: 'string', maxLength: 41 }, 30),
          max_steps: { type: 'integer', minimum: 1, maximum: 30 },
        },
        optional: [
          'name',
          'instructions',
          'add_tools',
          'remove_tools',
          'handover_keywords',
          'autonomous_ticket_categories',
          'max_steps',
        ],
      }),
      async run(call) {
        const { args } = call;
        const audience = args['audience'] as Audience;
        const current = await newest(audience);
        const all = await tools.list();
        const idsOf = (field: string): string[] =>
          ((args[field] as string[] | undefined) ?? []).map((name) => {
            const tool = all.find((item) => item.name === name);
            if (!tool) throw invalid(field, `The tool "${name}" does not exist`);
            return tool.id;
          });
        const removed = new Set(idsOf('remove_tools'));
        const toolIds = new Set([...current.toolIds, ...idsOf('add_tools')]);
        const keywords = args['handover_keywords'] as string[] | undefined;
        return saveProfile(call, audience, {
          ...inputOf(current),
          name: (args['name'] as string | undefined) ?? current.name,
          systemPrompt: (args['instructions'] as string | undefined) ?? current.systemPrompt,
          maxSteps: (args['max_steps'] as number | undefined) ?? current.maxSteps,
          autonomousTicketCategories:
            (args['autonomous_ticket_categories'] as string[] | undefined) ??
            current.autonomousTicketCategories,
          toolIds: [...toolIds].filter((id) => !removed.has(id)),
          handoverRules: keywords
            ? [
                ...current.handoverRules.filter((rule) => rule.kind !== 'keyword'),
                ...keywords.map((value) => ({ kind: 'keyword' as const, value })),
              ]
            : current.handoverRules,
        });
      },
    },
    {
      name: 'draft_procedure',
      spec: draftSpec({
        title: 'Draft a procedure',
        description: `Adds a procedure to an agent, or replaces the one with the same name, in a draft
version, and gives its review link. A rule guards one tool: the tool is refused unless every condition
holds. A condition compares a fact with a value. A fact is a dotted path: args.amount,
customer.plan, or results.get_order.delivered_at. older_than_days and within_days compare a date
with today.`,
        input: {
          audience: names(AUDIENCES),
          name: text('Name', 100),
          trigger: text('When it applies', 1_000),
          steps: {
            ...list(
              object(
                {
                  title: text('Title', 200),
                  instructions: text('Instructions', 4_000),
                  tools: list(
                    { type: 'string', maxLength: 64 },
                    50,
                    'Only these tools; any when left out',
                  ),
                },
                ['tools'],
              ),
              20,
            ),
            minItems: 1,
          },
          rules: list(
            object({
              tool: text('Tool', 64),
              conditions: {
                ...list(
                  object({ fact: text('Fact', 200), op: names(COMPARISONS), value: VALUE }, [
                    'value',
                  ]),
                  10,
                ),
                minItems: 1,
              },
              message: text('Policy in plain words', 500),
              on_refusal: names(['explain', 'handover']),
            }),
            30,
          ),
        },
        optional: ['rules'],
      }),
      async run(call) {
        const { args } = call;
        const audience = args['audience'] as Audience;
        const current = await newest(audience);
        const procedure = procedureOf(args);
        const input = inputOf(current);
        const index = input.procedures.findIndex((item) => item.name === procedure.name);
        if (index >= 0) input.procedures[index] = procedure;
        else input.procedures.push(procedure);
        return saveProfile(call, audience, input);
      },
    },
    {
      name: 'draft_data_policy',
      spec: draftSpec({
        title: 'Draft a data policy',
        description: `Reads the schema of the host's database, never its rows, and saves a draft of what
the agents may read. Gives notes to explain and the review link, where a person completes it.`,
        input: {
          connector: text('Connector', 100, 'Name of the database connector'),
          exclude_tables: list({ type: 'string', maxLength: 200 }, 200),
          protected_tables: list({ type: 'string', maxLength: 200 }, 200, 'Tables never written'),
        },
        optional: ['exclude_tables', 'protected_tables'],
      }),
      async run(call) {
        const connector = await connectorOf(call.args['connector'] as string);
        if (connector.kind !== 'database') throw conflict('This connector is not a database');
        const excluded = new Set((call.args['exclude_tables'] as string[] | undefined) ?? []);
        const guarded = new Set((call.args['protected_tables'] as string[] | undefined) ?? []);
        const { notes, ...input } = await policies.suggest(connector.id);
        const resources = input.resources
          .filter((resource) => !excluded.has(resource.tableName))
          .map((resource) => ({
            ...resource,
            protected: resource.protected || guarded.has(resource.tableName),
          }));
        const actor = auditActor(staffOf(call));
        const draft = await policies.saveDraft(actor, connector.id, { ...input, resources });
        return {
          notes: notes.slice(0, 30),
          customer_table: input.customerTable,
          tables: resources.map(({ tableName, scope, protected: isProtected }) => ({
            table: tableName,
            scope,
            protected: isProtected,
          })),
          review: await link(`/connectors/${connector.id}?policy=${draft.id}`),
        };
      },
    },
    {
      name: 'propose_settings',
      spec: draftSpec({
        title: 'Propose settings',
        description:
          'Prepares new values of general settings and gives a link where a person compares and saves them. Nothing is changed. Security settings cannot be proposed.',
        input: {
          values: {
            type: 'object',
            minProperties: 1,
            propertyNames: { enum: [...PROPOSABLE] },
            properties: Object.fromEntries(
              PROPOSABLE.map((name) => [name, { type: ['string', 'number', 'boolean', 'null'] }]),
            ),
            additionalProperties: false,
          },
        },
      }),
      async run(call) {
        staffOf(call);
        // After the #, the values stay in the browser of the person who opens the link
        const proposal = Buffer.from(JSON.stringify(call.args['values'])).toString('base64url');
        return { review: await link(`/settings/general?proposal=${proposal}`) };
      },
    },
  ];
}

/** Copies the editable part of a version. */
function inputOf(profile: AgentProfile): AgentProfileInput {
  const { name, systemPrompt, maxSteps, maxTokensPerTurn, handoverRules } = profile;
  return {
    name,
    systemPrompt,
    maxSteps,
    maxTokensPerTurn,
    handoverRules,
    autonomousTicketCategories: profile.autonomousTicketCategories,
    toolIds: profile.toolIds,
    collectionIds: profile.collectionIds,
    procedures: profile.procedures.map(({ id: _id, position: _position, ...rest }) => rest),
  };
}

/** Writes a full tool specification from the short form a model fills more reliably. */
function specOf(args: Record<string, unknown>, isHttp: boolean): ToolSpec {
  const parameters = args['parameters'] as {
    name: string;
    type: string;
    description: string;
    required: boolean;
    enum?: string[];
  }[];
  const inputSchema: JsonSchema = {
    type: 'object',
    properties: Object.fromEntries(
      parameters.map(({ name, type, description, enum: values }) => [
        name,
        { type, description, ...(values ? { enum: values } : {}) },
      ]),
    ),
    required: parameters.filter((item) => item.required).map((item) => item.name),
    additionalProperties: false,
  };
  const mapped = (field: string): Record<string, MappedValue> | undefined => {
    const used = args[field] as string[] | undefined;
    return used?.length ? Object.fromEntries(used.map((name) => [name, { arg: name }])) : undefined;
  };
  const [query, body] = [mapped('query'), mapped('body')];
  const risk = args['risk'] as Risk;
  const title = args['title'] as string;
  const card = {
    title: (args['card_title'] as string | undefined) ?? title,
    body: (args['card_body'] as string | undefined) ?? title,
  };
  return {
    title,
    description: args['description'] as string,
    audiences: args['audiences'] as Audience[],
    roles: (args['roles'] as Role[] | undefined) ?? [],
    risk,
    confirmation: args['confirmation'] as Confirmation,
    confirmationTemplate: risk === 'read' ? null : { en: card },
    inputSchema,
    outputSchema: null,
    bindings: (args['bindings'] as ToolSpec['bindings'] | undefined) ?? [],
    ownership: (args['ownership'] as ToolSpec['ownership'] | undefined) ?? null,
    outputFields: (args['outputs'] as string[] | undefined) ?? [],
    redactedFields: [],
    rateLimitPerMinute: 30,
    requestMapping: isHttp
      ? {
          method: (args['method'] as 'GET' | undefined) ?? 'GET',
          path: (args['path'] as string | undefined) ?? '/',
          ...(query ? { query } : {}),
          ...(body ? { body: { object: body } } : {}),
        }
      : null,
    databaseOperation: null,
    dataResourceId: null,
    sqlText: null,
  };
}

/** Writes a procedure from its short form, where the conditions of a rule must all hold. */
function procedureOf(args: Record<string, unknown>): ProcedureInput {
  const rules = (args['rules'] ?? []) as {
    tool: string;
    conditions: { fact: string; op: Comparison; value?: unknown }[];
    message: string;
    on_refusal: ProcedureRule['onRefusal'];
  }[];
  const steps = args['steps'] as { title: string; instructions: string; tools?: string[] }[];
  return {
    name: args['name'] as string,
    trigger: args['trigger'] as string,
    enabled: true,
    steps: steps.map((step) => ({ ...step, tools: step.tools ?? null })),
    rules: rules.map((rule) => ({
      tool: rule.tool,
      message: rule.message,
      onRefusal: rule.on_refusal,
      condition: {
        op: 'and',
        conditions: rule.conditions.map(({ fact, op, value }): Condition => ({
          op,
          left: { fact },
          ...(value === undefined ? {} : { right: { value } }),
        })),
      },
    })),
  };
}
