import {
  grantWarnings,
  policyProblems,
  schemaDrift,
  type DataPolicy,
  type DataResourceInput,
  type SchemaSnapshot,
} from '../../domain/data-policy.ts';
import { DomainError, invalid, notFound } from '../../domain/errors.ts';
import type { ID } from '../../domain/ids.ts';
import type { Clock, Logger, UnitOfWork } from '../../domain/ports/platform.ts';
import type {
  ConnectorRepository,
  DataPolicyRepository,
  SchemaIntrospector,
  ToolConnectorConfig,
  ToolRepository,
} from '../../domain/ports/tools.ts';
import type { ToolSpec } from '../../domain/tool.ts';
import { newId } from '../../domain/ids.ts';
import { SYSTEM, type AuditActor, type AuditService } from './audit-service.ts';
import { suggestPolicy } from './policy-suggestion.ts';
import { toolsOfPolicy } from './policy-tools.ts';

export interface DataPolicyInput {
  customerTable: string;
  customerKeyColumn: string;
  resources: DataResourceInput[];
}

interface Dependencies {
  connectors: ConnectorRepository;
  policies: DataPolicyRepository;
  tools: ToolRepository;
  schemas: SchemaIntrospector;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
  logger: Logger;
}

/** Keeps what each database connector may reach, and the tools generated from it. */
export class DataPolicyService {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  /** Reads the schema of the host database, never its rows. */
  async introspect(connectorId: ID): Promise<SchemaSnapshot> {
    return this.#deps.schemas.snapshot(await this.#connector(connectorId));
  }

  /** Drafts a policy from the schema. Nothing is saved: the draft is for a person to review. */
  async suggest(connectorId: ID): Promise<ReturnType<typeof suggestPolicy>> {
    return suggestPolicy(await this.introspect(connectorId));
  }

  async list(connectorId: ID): Promise<DataPolicy[]> {
    await this.#connector(connectorId);
    return this.#deps.policies.list(connectorId);
  }

  async get(id: ID): Promise<DataPolicy> {
    const policy = await this.#deps.policies.find(id);
    if (!policy) throw notFound('Data policy');
    return policy;
  }

  /** Lists the tools a policy would generate, with what to look at before publishing it. */
  async review(id: ID): Promise<{
    policy: DataPolicy;
    problems: string[];
    warnings: string[];
    tools: { name: string; spec: ToolSpec }[];
  }> {
    const policy = await this.get(id);
    return {
      policy,
      problems: policyProblems(policy, policy.schemaSnapshot),
      warnings: grantWarnings(policy, policy.schemaSnapshot),
      tools: toolsOfPolicy(policy),
    };
  }

  /** Saves a new version of a policy with the current schema of the host. */
  async saveDraft(actor: AuditActor, connectorId: ID, input: DataPolicyInput): Promise<DataPolicy> {
    const { policies, audit, clock } = this.#deps;
    const schemaSnapshot = await this.introspect(connectorId);
    const id = await policies.insert(
      {
        ...input,
        connectorId,
        schemaSnapshot,
        createdBy: actor.kind === 'staff' ? actor.id : null,
      },
      clock.now(),
    );
    await audit.record(actor, 'data_policy.drafted', { kind: 'data_policy', id });
    return this.get(id);
  }

  /**
   * Publishes a policy: its tools are generated as ordinary versions, and the tools of the
   * previous policy that it no longer stands for are turned off.
   * @throws DomainError listing every floor or mismatch with the host's schema.
   */
  async publish(actor: AuditActor, id: ID): Promise<{ policy: DataPolicy; warnings: string[] }> {
    const { policies, tools, tx, clock, audit } = this.#deps;
    const policy = await this.get(id);
    const current = await this.introspect(policy.connectorId);
    const problems = [...policyProblems(policy, current), ...schemaDrift(policy, current).values()];
    if (problems.length > 0) {
      throw new DomainError('invalid', `The policy cannot be published: ${problems.join('. ')}`, {
        reason: 'security_floor',
        fields: Object.fromEntries(problems.map((text, index) => [`problem${index + 1}`, text])),
      });
    }
    const createdBy = actor.kind === 'staff' ? actor.id : null;
    const generated = toolsOfPolicy(policy);
    await tx.withinTx(async () => {
      const now = clock.now();
      await policies.publish(policy, now);
      const kept = new Set<ID>();
      for (const { name, spec } of generated) {
        const existing = await tools.findByName(name);
        if (existing && existing.connectorId !== policy.connectorId) {
          throw invalid('resources', `Another tool is already named "${name}": change the label`);
        }
        const toolId = existing?.id ?? newId();
        if (!existing) {
          const { connectorId } = policy;
          await tools.insert({ id: toolId, name, kind: 'database', connectorId, createdBy }, now);
        }
        await tools.publish(toolId, await tools.insertVersion(toolId, spec, createdBy, now), now);
        kept.add(toolId);
      }
      for (const definition of await tools.published()) {
        const obsolete =
          definition.connectorId === policy.connectorId &&
          definition.dataResourceId !== null &&
          !kept.has(definition.toolId);
        if (obsolete) await tools.setEnabled(definition.toolId, false, now);
      }
      await audit.record(
        actor,
        'data_policy.published',
        { kind: 'data_policy', id },
        {
          version: policy.version,
          tools: generated.map((tool) => tool.name),
        },
      );
    });
    return { policy: await this.get(id), warnings: grantWarnings(policy, current) };
  }

  /** Turns off the tools whose table or columns changed in the host's schema, every night. */
  async checkSchemas(): Promise<void> {
    const { connectors, policies, logger } = this.#deps;
    for (const connector of await connectors.list()) {
      if (connector.kind !== 'database' || !connector.active) continue;
      const policy = await policies.published(connector.id);
      if (!policy) continue;
      try {
        await this.#disableOutdated(policy, await this.introspect(connector.id));
      } catch (error) {
        logger.warn('schema check failed', {
          connectorId: connector.id,
          reason: (error as Error).message,
        });
      }
    }
  }

  /** Checks one connector at once, after a call found that the schema had changed. */
  async checkConnector(connectorId: ID): Promise<void> {
    const policy = await this.#deps.policies.published(connectorId);
    if (policy) await this.#disableOutdated(policy, await this.introspect(connectorId));
  }

  async #disableOutdated(policy: DataPolicy, current: SchemaSnapshot): Promise<void> {
    const { tools, clock, audit } = this.#deps;
    const broken = schemaDrift(policy, current);
    if (broken.size === 0) return;
    for (const definition of await tools.published()) {
      const reason = definition.dataResourceId ? broken.get(definition.dataResourceId) : undefined;
      if (!reason) continue;
      await tools.setEnabled(definition.toolId, false, clock.now());
      const target = { kind: 'tool', id: definition.toolId };
      await audit.record(SYSTEM, 'tool.disabled', target, { reason });
    }
  }

  async #connector(id: ID): Promise<ToolConnectorConfig> {
    const connector = await this.#deps.connectors.find(id);
    if (connector?.kind !== 'database') throw notFound('Database connector');
    return connector;
  }
}
