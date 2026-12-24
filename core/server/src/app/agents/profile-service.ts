import { DomainError, invalid, notFound } from '../../domain/errors.ts';
import type { ID } from '../../domain/ids.ts';
import type { ProfileRepository } from '../../domain/ports/agents.ts';
import type { KnowledgeRepository } from '../../domain/ports/knowledge.ts';
import type { Clock, UnitOfWork } from '../../domain/ports/platform.ts';
import type { TicketRepository } from '../../domain/ports/tickets.ts';
import type { ToolRepository } from '../../domain/ports/tools.ts';
import { AUDIENCES, type Audience } from '../../domain/principal.ts';
import type { AgentProfile, AgentProfileInput } from '../../domain/profile.ts';
import type { SimulationResult } from '../../domain/simulation.ts';
import { newId } from '../../domain/ids.ts';
import { SYSTEM, type AuditActor, type AuditService } from '../tools/audit-service.ts';
import { DEFAULT_CATEGORIES, DEFAULT_PROFILES, DEFAULT_TOOLS } from './default-profiles.ts';
import type { SimulationService } from './simulation-service.ts';

const DEFAULT_COLLECTION = 'General';

interface Dependencies {
  profiles: ProfileRepository;
  simulations: SimulationService;
  tools: ToolRepository;
  knowledge: KnowledgeRepository;
  tickets: TicketRepository;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
}

/** Keeps the versions of the agents: a change is a new draft, and a person publishes it. */
export class AgentProfileService {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  /** Lists the versions of the agent of an audience, newest first. */
  versions(audience: Audience): Promise<AgentProfile[]> {
    return this.#deps.profiles.versions(audience);
  }

  published(audience: Audience): Promise<AgentProfile | null> {
    return this.#deps.profiles.published(audience);
  }

  async get(id: ID): Promise<AgentProfile> {
    const profile = await this.#deps.profiles.find(id);
    if (!profile) throw notFound('Agent version');
    return profile;
  }

  /**
   * Saves a new version of an agent, as a draft.
   * @throws DomainError when a tool is not made for the audience or a reference is unknown.
   */
  async saveDraft(
    actor: AuditActor,
    audience: Audience,
    input: AgentProfileInput,
  ): Promise<AgentProfile> {
    const { profiles, audit, clock } = this.#deps;
    await this.#assertInput(audience, input);
    const createdBy = actor.kind === 'staff' ? actor.id : null;
    const id = await profiles.insert(audience, input, createdBy, clock.now());
    const profile = await this.get(id);
    await audit.record(
      actor,
      'profile.drafted',
      { kind: 'profile', id },
      {
        audience,
        version: profile.version,
      },
    );
    return profile;
  }

  /**
   * Makes a version the one of the new conversations. Its simulations run first.
   * @param override reason to publish in spite of a failing case; it is audited.
   * @throws DomainError when a case fails and no reason is given.
   */
  async publish(
    actor: AuditActor,
    id: ID,
    override?: string,
  ): Promise<{ profile: AgentProfile; results: SimulationResult[] }> {
    const { profiles, simulations, audit, tx, clock } = this.#deps;
    const profile = await this.get(id);
    await this.#assertInput(profile.audience, profile);
    const results = await simulations.run(id);
    const failed = results.filter((result) => !result.passed);
    if (failed.length > 0 && !override) {
      throw new DomainError(
        'conflict',
        `${failed.length} of ${results.length} simulations failed`,
        {
          reason: 'simulations_failed',
        },
      );
    }
    const previous = await profiles.published(profile.audience);
    await tx.withinTx(async () => {
      await profiles.publish(profile, clock.now());
      await audit.record(
        actor,
        'profile.published',
        { kind: 'profile', id },
        {
          audience: profile.audience,
          versionId: { before: previous?.id ?? null, after: id },
          ...(failed.length > 0 ? { override, failedSimulations: failed.length } : {}),
        },
      );
    });
    return { profile: await this.get(id), results };
  }

  /** Gives a new installation its categories, a collection and its three agents. */
  async ensureDefaults(): Promise<void> {
    const { profiles, tools, knowledge, tickets, tx, clock } = this.#deps;
    const now = clock.now();
    await tx.withinTx(async () => {
      if ((await tickets.categories()).length === 0) {
        for (const [position, category] of DEFAULT_CATEGORIES.entries()) {
          await tickets.insertCategory({ ...category, id: newId(), position, active: true }, now);
        }
      }
      let missing = false;
      for (const audience of AUDIENCES) {
        if ((await profiles.published(audience)) === null) missing = true;
      }
      if (!missing) return;
      let collectionIds = (await knowledge.collections()).map((collection) => collection.id);
      if (collectionIds.length === 0) {
        const id = newId();
        await knowledge.insertCollection({
          id,
          name: DEFAULT_COLLECTION,
          description: null,
          createdAt: now,
          updatedAt: now,
        });
        collectionIds = [id];
      }
      const published = await tools.published();
      for (const audience of AUDIENCES) {
        if (await profiles.published(audience)) continue;
        const names = audience === 'admin' ? null : new Set(DEFAULT_TOOLS[audience]);
        const id = await profiles.insert(
          audience,
          {
            ...DEFAULT_PROFILES[audience],
            maxSteps: audience === 'admin' ? 15 : 8,
            maxTokensPerTurn: audience === 'admin' ? 200_000 : 100_000,
            autonomousTicketCategories: [],
            toolIds: published
              .filter((tool) => tool.kind === 'builtin' && tool.audiences.includes(audience))
              .filter((tool) => names === null || names.has(tool.name))
              .map((tool) => tool.toolId),
            collectionIds,
            procedures: [],
          },
          null,
          now,
        );
        await profiles.publish(await this.get(id), now);
        await this.#deps.audit.record(
          SYSTEM,
          'profile.published',
          { kind: 'profile', id },
          {
            audience,
          },
        );
      }
    });
  }

  async #assertInput(audience: Audience, input: AgentProfileInput): Promise<void> {
    const { tools, knowledge, tickets } = this.#deps;
    const names = new Set<string>();
    const published = new Map((await tools.published()).map((tool) => [tool.toolId, tool]));
    for (const toolId of new Set(input.toolIds)) {
      const tool = await tools.find(toolId);
      if (!tool) throw invalid('toolIds', 'A tool does not exist');
      names.add(tool.name);
      const definition = published.get(toolId);
      if (definition && !definition.audiences.includes(audience)) {
        throw invalid('toolIds', `The tool "${tool.name}" is not made for the ${audience} agent`);
      }
    }
    for (const id of new Set(input.collectionIds)) {
      if (!(await knowledge.findCollection(id))) {
        throw invalid('collectionIds', 'A collection does not exist');
      }
    }
    const procedures = input.procedures.map((procedure) => procedure.name);
    if (new Set(procedures).size !== procedures.length) {
      throw invalid('procedures', 'Two procedures have the same name');
    }
    for (const { name, steps, rules } of input.procedures) {
      const used = [
        ...steps.flatMap((step) => step.tools ?? []),
        ...rules.map((rule) => rule.tool),
      ];
      const unknown = used.find((tool) => !names.has(tool));
      if (unknown) {
        throw invalid('procedures', `"${name}" uses "${unknown}", which this agent does not have`);
      }
    }
    const keys = new Set((await tickets.categories()).map((category) => category.key));
    const categories = [
      ...input.autonomousTicketCategories,
      ...input.handoverRules.flatMap((rule) => (rule.kind === 'category' ? [rule.value] : [])),
    ];
    const missing = categories.find((key) => !keys.has(key));
    if (missing) throw invalid('handoverRules', `The category "${missing}" does not exist`);
  }
}
