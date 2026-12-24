import { newId, type ID } from '../../domain/ids.ts';
import type {
  ProfileRepository,
  SimulationRepository,
  TopicRepository,
} from '../../domain/ports/agents.ts';
import type { Audience } from '../../domain/principal.ts';
import type { Procedure } from '../../domain/procedure.ts';
import type { AgentProfile, AgentProfileInput } from '../../domain/profile.ts';
import type { SimulationCase, SimulationResult } from '../../domain/simulation.ts';
import type { Topic } from '../../domain/topic.ts';
import { jsonb, type Database } from './database.ts';

export class PgProfileRepository implements ProfileRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async published(audience: Audience): Promise<AgentProfile | null> {
    const row = await this.#database.db
      .selectFrom('agentProfiles')
      .select('publishedVersionId')
      .where('audience', '=', audience)
      .executeTakeFirst();
    return row?.publishedVersionId ? this.find(row.publishedVersionId) : null;
  }

  async find(versionId: ID): Promise<AgentProfile | null> {
    const row = await this.#select()
      .where('agentProfileVersions.id', '=', versionId)
      .executeTakeFirst();
    return row ? this.#complete(row) : null;
  }

  async versions(audience: Audience): Promise<AgentProfile[]> {
    const rows = await this.#select()
      .where('audience', '=', audience)
      .orderBy('version', 'desc')
      .execute();
    return Promise.all(rows.map((row) => this.#complete(row)));
  }

  async insert(
    audience: Audience,
    input: AgentProfileInput,
    createdBy: ID | null,
    now: Date,
  ): Promise<ID> {
    const id = newId();
    const { toolIds, collectionIds, procedures, handoverRules, ...values } = input;
    await this.#database.withinTx(async () => {
      const { db } = this.#database;
      // The update takes a lock, so two drafts saved together get different versions
      const { id: profileId } = await db
        .insertInto('agentProfiles')
        .values({ id: newId(), audience, createdAt: now, updatedAt: now })
        .onConflict((conflict) => conflict.column('audience').doUpdateSet({ updatedAt: now }))
        .returning('id')
        .executeTakeFirstOrThrow();
      const { last } = await db
        .selectFrom('agentProfileVersions')
        .select((eb) => eb.fn.max('version').as('last'))
        .where('profileId', '=', profileId)
        .executeTakeFirstOrThrow();
      await db
        .insertInto('agentProfileVersions')
        .values({
          ...values,
          id,
          profileId,
          version: (last ?? 0) + 1,
          handoverRules: jsonb(handoverRules),
          createdBy,
          createdAt: now,
        })
        .execute();
      if (toolIds.length > 0) {
        await db
          .insertInto('profileTools')
          .values(toolIds.map((toolId) => ({ profileVersionId: id, toolId })))
          .execute();
      }
      if (collectionIds.length > 0) {
        await db
          .insertInto('profileCollections')
          .values(collectionIds.map((collectionId) => ({ profileVersionId: id, collectionId })))
          .execute();
      }
      if (procedures.length > 0) {
        await db
          .insertInto('procedures')
          .values(
            procedures.map((procedure, position) => ({
              id: newId(),
              profileVersionId: id,
              name: procedure.name,
              trigger: procedure.trigger,
              steps: jsonb(procedure.steps),
              rules: jsonb(procedure.rules),
              enabled: procedure.enabled,
              position,
              createdAt: now,
            })),
          )
          .execute();
      }
    });
    return id;
  }

  async publish(profile: AgentProfile, now: Date): Promise<void> {
    await this.#database.withinTx(async () => {
      await this.#database.db
        .updateTable('agentProfileVersions')
        .set({ publishedAt: now })
        .where('id', '=', profile.id)
        .execute();
      await this.#database.db
        .updateTable('agentProfiles')
        .set({ publishedVersionId: profile.id, updatedAt: now })
        .where('id', '=', profile.profileId)
        .execute();
    });
  }

  #select() {
    return this.#database.db
      .selectFrom('agentProfileVersions')
      .innerJoin('agentProfiles', 'agentProfiles.id', 'profileId')
      .select([
        'agentProfileVersions.id',
        'profileId',
        'audience',
        'version',
        'name',
        'systemPrompt',
        'modelTask',
        'maxSteps',
        'maxTokensPerTurn',
        'handoverRules',
        'autonomousTicketCategories',
        'agentProfileVersions.createdAt',
        'publishedAt',
      ])
      .select((eb) =>
        eb(
          'agentProfiles.publishedVersionId',
          'is not distinct from',
          eb.ref('agentProfileVersions.id'),
        ).as('published'),
      )
      .$castTo<Omit<AgentProfile, 'toolIds' | 'collectionIds' | 'procedures'>>();
  }

  async #complete(
    row: Omit<AgentProfile, 'toolIds' | 'collectionIds' | 'procedures'>,
  ): Promise<AgentProfile> {
    const { db } = this.#database;
    const [tools, collections, procedures] = await Promise.all([
      db
        .selectFrom('profileTools')
        .select('toolId')
        .where('profileVersionId', '=', row.id)
        .execute(),
      db
        .selectFrom('profileCollections')
        .select('collectionId')
        .where('profileVersionId', '=', row.id)
        .execute(),
      db
        .selectFrom('procedures')
        .select(['id', 'name', 'trigger', 'steps', 'rules', 'position', 'enabled'])
        .where('profileVersionId', '=', row.id)
        .orderBy('position')
        .$castTo<Procedure>()
        .execute(),
    ]);
    return {
      ...row,
      toolIds: tools.map((tool) => tool.toolId),
      collectionIds: collections.map((collection) => collection.collectionId),
      procedures,
    };
  }
}

export class PgTopicRepository implements TopicRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  list(): Promise<Topic[]> {
    return this.#database.db
      .selectFrom('topics')
      .selectAll()
      .orderBy('name')
      .$castTo<Topic>()
      .execute();
  }

  async insert(topic: Topic): Promise<void> {
    await this.#database.db
      .insertInto('topics')
      .values(topic)
      .onConflict((conflict) => conflict.column('name').doNothing())
      .execute();
  }

  async update(id: ID, changes: Partial<Topic>): Promise<void> {
    await this.#database.db.updateTable('topics').set(changes).where('id', '=', id).execute();
  }

  async moveTickets(from: ID, to: ID): Promise<void> {
    await this.#database.db
      .updateTable('tickets')
      .set({ topicId: to })
      .where('topicId', '=', from)
      .execute();
  }
}

export class PgSimulationRepository implements SimulationRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async cases(audience?: Audience): Promise<SimulationCase[]> {
    let select = this.#cases();
    if (audience) select = select.where('audience', '=', audience);
    return select.orderBy('name').$castTo<SimulationCase>().execute();
  }

  async find(id: ID): Promise<SimulationCase | null> {
    const row = await this.#cases()
      .where('id', '=', id)
      .$castTo<SimulationCase>()
      .executeTakeFirst();
    return row ?? null;
  }

  async save(simulation: SimulationCase, createdBy: ID | null): Promise<void> {
    const { id, createdAt, updatedAt, audience, name } = simulation;
    const values = {
      audience,
      name,
      transcript: jsonb(simulation.transcript),
      persona: jsonb(simulation.persona),
      customer: jsonb(simulation.customer),
      recordedResults: jsonb(simulation.recordedResults),
      expectations: jsonb(simulation.expectations),
      updatedAt,
    };
    await this.#database.db
      .insertInto('simulationCases')
      .values({ id, ...values, createdBy, createdAt })
      .onConflict((conflict) => conflict.column('id').doUpdateSet(values))
      .execute();
  }

  async delete(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('simulationCases').where('id', '=', id).execute();
  }

  async addResult(result: SimulationResult): Promise<void> {
    await this.#database.db
      .insertInto('simulationResults')
      .values({ ...result, trace: jsonb(result.trace) })
      .execute();
  }

  results(profileVersionId: ID): Promise<SimulationResult[]> {
    return this.#database.db
      .selectFrom('simulationResults')
      .selectAll()
      .where('profileVersionId', '=', profileVersionId)
      .orderBy('createdAt', 'desc')
      .limit(200)
      .$castTo<SimulationResult>()
      .execute();
  }

  #cases() {
    return this.#database.db
      .selectFrom('simulationCases')
      .select([
        'id',
        'audience',
        'name',
        'transcript',
        'persona',
        'customer',
        'recordedResults',
        'expectations',
        'createdAt',
        'updatedAt',
      ]);
  }
}
