import {
  customerPrincipal,
  type CustomerIdentityService,
} from '../../app/identity/customer-identity-service.ts';
import type { AuditService } from '../../app/tools/audit-service.ts';
import { auditActor } from '../../app/tools/audit-service.ts';
import type { DataPolicyInput, DataPolicyService } from '../../app/tools/data-policy-service.ts';
import type { ToolGateway } from '../../app/tools/tool-gateway.ts';
import type { ToolService } from '../../app/tools/tool-service.ts';
import { DomainError, invalid, notFound } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type { Principal, StaffPrincipal } from '../../domain/principal.ts';
import type { ToolDefinition, ToolSpec } from '../../domain/tool.ts';
import { requester, staffOf } from '../access.ts';
import type { HandlersOf, Schemas } from '../types.ts';
import { connectorView, policyView, specView, toolView } from '../views.ts';

interface Dependencies {
  tools: ToolService;
  policies: DataPolicyService;
  gateway: ToolGateway;
  identity: CustomerIdentityService;
  audit: AuditService;
}

/** Connections to the host app, data policies, tools and their test bench. */
export function toolHandlers(
  services: Dependencies,
): HandlersOf<
  | 'listConnectors'
  | 'createConnector'
  | 'updateConnector'
  | 'getDatabaseSchema'
  | 'suggestDataPolicy'
  | 'listDataPolicies'
  | 'createDataPolicy'
  | 'getDataPolicy'
  | 'publishDataPolicy'
  | 'listTools'
  | 'saveTool'
  | 'getTool'
  | 'enableTool'
  | 'publishTool'
  | 'testTool'
> {
  const { tools, policies, gateway, identity, audit } = services;

  const versionView = (
    definition: ToolDefinition,
    publishedVersionId: ID | null,
  ): Schemas['ToolVersion'] => {
    const { id, toolId, name, kind, version, createdAt, publishedAt } = definition;
    return {
      ...{ id, toolId, name, kind, version, createdAt, publishedAt },
      published: id === publishedVersionId,
      spec: specView(definition),
      problems: kind === 'builtin' ? [] : tools.problemsOf(name, kind, definition),
    };
  };
  const reviewOf = async (id: ID): Promise<Schemas['DataPolicyReview']> => {
    const { policy, problems, warnings, tools: generated } = await policies.review(id);
    return {
      ...policyView(policy),
      problems,
      warnings,
      tools: generated.map(({ name, spec }) => ({ name, spec: specView(spec) })),
    };
  };
  /** Stands in for the requester of the audience under test, with the rights of nobody else. */
  const testPrincipal = async (
    staff: StaffPrincipal,
    { audience, customerId }: Schemas['ToolTest']['principal'],
  ): Promise<Principal> => {
    if (audience === 'admin') return staff;
    if (audience === 'visitor') return { kind: 'visitor', id: newId(), language: staff.language };
    const customer = customerId ? await identity.find(customerId) : null;
    if (!customer) throw invalid('principal.customerId', 'Choose the customer to test with');
    return customerPrincipal(customer);
  };

  return {
    async listConnectors() {
      return { items: (await tools.listConnectors()).map(connectorView) };
    },
    async createConnector(request) {
      const actor = auditActor(requester(request));
      const { connector, assertionKey } = await tools.createConnector(actor, request.body);
      return { connector: connectorView(connector), assertionKey };
    },
    async updateConnector(request) {
      const actor = auditActor(requester(request));
      return connectorView(await tools.updateConnector(actor, request.path.id, request.body));
    },
    getDatabaseSchema: ({ path }) => policies.introspect(path.id),
    suggestDataPolicy: ({ path }) => policies.suggest(path.id),
    async listDataPolicies({ path }) {
      const items = (await policies.list(path.id)).map((policy) => {
        const { id, version, createdAt, publishedAt, resources } = policy;
        return { id, version, resources: resources.length, createdAt, publishedAt };
      });
      return { items };
    },
    async createDataPolicy(request) {
      const actor = auditActor(requester(request));
      const input = request.body as DataPolicyInput;
      return reviewOf((await policies.saveDraft(actor, request.path.id, input)).id);
    },
    getDataPolicy: ({ path }) => reviewOf(path.id),
    async publishDataPolicy(request) {
      await policies.publish(auditActor(requester(request)), request.path.id);
      return reviewOf(request.path.id);
    },
    async listTools() {
      const all = await tools.list();
      const published = await tools.publishedVersions();
      return {
        items: all.map((tool) => toolView(tool, published.get(tool.id) ?? null)),
      };
    },
    async saveTool(request) {
      const { spec, ...input } = request.body;
      const actor = auditActor(requester(request));
      const draft = await tools.saveDraft(actor, { ...input, spec: spec as ToolSpec });
      return versionView(draft, null);
    },
    async getTool({ path }) {
      const { tool, versions } = await tools.get(path.id);
      return {
        tool: toolView(tool),
        versions: versions.map((version) => versionView(version, tool.publishedVersionId)),
      };
    },
    async enableTool(request) {
      const { path, body } = request;
      const actor = auditActor(requester(request));
      return toolView(await tools.setEnabled(actor, path.id, body.enabled));
    },
    async publishTool(request) {
      const { id, versionId } = request.path;
      const published = await tools.publish(auditActor(requester(request)), id, versionId);
      return versionView(published, versionId);
    },
    async testTool(request) {
      const staff = staffOf(request);
      const { versionId, args, principal, confirmed } = request.body;
      const definition = await tools.findVersion(versionId);
      if (!definition) throw notFound('Tool version');
      if (definition.risk !== 'read' && !confirmed) {
        throw new DomainError('conflict', 'This tool changes data: confirm the test first', {
          reason: 'confirmation_required',
        });
      }
      const target = { kind: 'tool', id: definition.toolId };
      await audit.record(auditActor(staff), 'tool.tested', target, { versionId, principal });
      const tester = await testPrincipal(staff, principal);
      const test = await gateway.testRun(definition, tester, principal.audience, args);
      const { outcome } = test;
      return {
        // The bench never proposes an action: nothing is left pending
        outcome: outcome.status as Exclude<typeof outcome.status, 'pending'>,
        ...('reason' in outcome ? { reason: outcome.reason } : {}),
        ...('refusedBy' in outcome ? { refusedBy: outcome.refusedBy } : {}),
        request: test.requests,
        response: test.raw,
        status: test.status,
        output: outcome.status === 'ok' ? outcome.data : null,
      };
    },
  };
}
