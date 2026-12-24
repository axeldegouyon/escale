import type { DataPolicy, DataResource, DataResourceInput } from '../../domain/data-policy.ts';
import { newId, type ID } from '../../domain/ids.ts';
import { decodeCursor, toPage, type Page, type PageRequest } from '../../domain/page.ts';
import type { PendingAction, PendingActionStatus } from '../../domain/pending-action.ts';
import type {
  ConnectorRepository,
  DataPolicyRepository,
  PendingActionRepository,
  ToolConnectorConfig,
  ToolRepository,
} from '../../domain/ports/tools.ts';
import type { Tool, ToolDefinition, ToolKind, ToolSpec } from '../../domain/tool.ts';
import { jsonb, type Database } from './database.ts';

export class PgConnectorRepository implements ConnectorRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  list(): Promise<ToolConnectorConfig[]> {
    return this.#database.db.selectFrom('toolConnectors').selectAll().orderBy('name').execute();
  }

  async find(id: ID): Promise<ToolConnectorConfig | null> {
    const row = await this.#database.db
      .selectFrom('toolConnectors')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async insert(
    connector: Omit<ToolConnectorConfig, 'createdAt' | 'updatedAt' | 'publishedPolicyId'> & {
      createdBy: ID | null;
    },
    now: Date,
  ): Promise<void> {
    await this.#database.db
      .insertInto('toolConnectors')
      .values({ ...connector, createdAt: now, updatedAt: now })
      .execute();
  }

  async update(id: ID, changes: Partial<ToolConnectorConfig>, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('toolConnectors')
      .set({ ...changes, updatedAt: now })
      .where('id', '=', id)
      .execute();
  }
}

export class PgDataPolicyRepository implements DataPolicyRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async list(connectorId: ID): Promise<DataPolicy[]> {
    const rows = await this.#database.db
      .selectFrom('dataPolicies')
      .selectAll()
      .where('connectorId', '=', connectorId)
      .orderBy('version', 'desc')
      .execute();
    const resources = await this.#resources(rows.map((row) => row.id));
    return rows.map((row) => ({ ...row, resources: resources.get(row.id) ?? [] }));
  }

  async find(id: ID): Promise<DataPolicy | null> {
    const row = await this.#database.db
      .selectFrom('dataPolicies')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? { ...row, resources: (await this.#resources([id])).get(id) ?? [] } : null;
  }

  async findResource(id: ID): Promise<{ policy: DataPolicy; resource: DataResource } | null> {
    const row = await this.#database.db
      .selectFrom('dataResources')
      .select('policyId')
      .where('id', '=', id)
      .executeTakeFirst();
    const policy = row ? await this.find(row.policyId) : null;
    const resource = policy?.resources.find((item) => item.id === id);
    return policy && resource ? { policy, resource } : null;
  }

  async published(connectorId: ID): Promise<DataPolicy | null> {
    const row = await this.#database.db
      .selectFrom('toolConnectors')
      .select('publishedPolicyId')
      .where('id', '=', connectorId)
      .executeTakeFirst();
    return row?.publishedPolicyId ? this.find(row.publishedPolicyId) : null;
  }

  async insert(
    policy: Pick<
      DataPolicy,
      'connectorId' | 'customerTable' | 'customerKeyColumn' | 'schemaSnapshot'
    > & { resources: DataResourceInput[]; createdBy: ID | null },
    now: Date,
  ): Promise<ID> {
    const id = newId();
    const { resources, schemaSnapshot, ...values } = policy;
    await this.#database.withinTx(async () => {
      // The lock on the connector gives two drafts saved together different versions
      await this.#database.db
        .selectFrom('toolConnectors')
        .select('id')
        .where('id', '=', policy.connectorId)
        .forUpdate()
        .execute();
      const { last } = await this.#database.db
        .selectFrom('dataPolicies')
        .select((eb) => eb.fn.max('version').as('last'))
        .where('connectorId', '=', policy.connectorId)
        .executeTakeFirstOrThrow();
      await this.#database.db
        .insertInto('dataPolicies')
        .values({
          ...values,
          id,
          version: (last ?? 0) + 1,
          schemaSnapshot: jsonb(schemaSnapshot),
          createdAt: now,
        })
        .execute();
      if (resources.length === 0) return;
      await this.#database.db
        .insertInto('dataResources')
        .values(
          resources.map((resource) => ({
            ...resource,
            id: newId(),
            policyId: id,
            ownershipPath: jsonb(resource.ownershipPath),
            operations: jsonb(resource.operations),
            columns: jsonb(resource.columns),
          })),
        )
        .execute();
    });
    return id;
  }

  async publish(policy: DataPolicy, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('dataPolicies')
      .set({ publishedAt: now })
      .where('id', '=', policy.id)
      .execute();
    await this.#database.db
      .updateTable('toolConnectors')
      .set({ publishedPolicyId: policy.id, updatedAt: now })
      .where('id', '=', policy.connectorId)
      .execute();
  }

  /** Reads the resources of policies, by the ID of their policy. */
  async #resources(policyIds: ID[]): Promise<Map<ID, DataResource[]>> {
    if (policyIds.length === 0) return new Map();
    const rows = await this.#database.db
      .selectFrom('dataResources')
      .selectAll()
      .where('policyId', 'in', policyIds)
      .orderBy('label')
      .execute();
    const byPolicy = new Map<ID, DataResource[]>();
    for (const { policyId, ...resource } of rows) {
      byPolicy.set(policyId, [...(byPolicy.get(policyId) ?? []), resource]);
    }
    return byPolicy;
  }
}

export class PgToolRepository implements ToolRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  list(): Promise<Tool[]> {
    return this.#database.db.selectFrom('tools').selectAll().orderBy('name').execute();
  }

  async find(id: ID): Promise<Tool | null> {
    const row = await this.#database.db
      .selectFrom('tools')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async findByName(name: string): Promise<Tool | null> {
    const row = await this.#database.db
      .selectFrom('tools')
      .selectAll()
      .where('name', '=', name)
      .executeTakeFirst();
    return row ?? null;
  }

  async insert(
    tool: { id: ID; name: string; kind: ToolKind; connectorId: ID | null; createdBy: ID | null },
    now: Date,
  ): Promise<void> {
    await this.#database.db
      .insertInto('tools')
      .values({ ...tool, createdAt: now, updatedAt: now })
      .execute();
  }

  async setEnabled(id: ID, enabled: boolean, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('tools')
      .set({ enabled, updatedAt: now })
      .where('id', '=', id)
      .execute();
  }

  versions(toolId: ID): Promise<ToolDefinition[]> {
    return this.#definitions().where('toolId', '=', toolId).orderBy('version', 'desc').execute();
  }

  async findVersion(versionId: ID): Promise<ToolDefinition | null> {
    const row = await this.#definitions()
      .where('toolVersions.id', '=', versionId)
      .executeTakeFirst();
    return row ?? null;
  }

  async insertVersion(toolId: ID, spec: ToolSpec, createdBy: ID | null, now: Date): Promise<ID> {
    const id = newId();
    await this.#database.withinTx(async () => {
      await this.#database.db
        .selectFrom('tools')
        .select('id')
        .where('id', '=', toolId)
        .forUpdate()
        .execute();
      const { last } = await this.#database.db
        .selectFrom('toolVersions')
        .select((eb) => eb.fn.max('version').as('last'))
        .where('toolId', '=', toolId)
        .executeTakeFirstOrThrow();
      await this.#database.db
        .insertInto('toolVersions')
        .values({
          id,
          toolId,
          version: (last ?? 0) + 1,
          title: spec.title,
          description: spec.description,
          audiences: spec.audiences,
          roles: spec.roles,
          risk: spec.risk,
          confirmation: spec.confirmation,
          confirmationTemplate: jsonb(spec.confirmationTemplate),
          inputSchema: jsonb(spec.inputSchema),
          outputSchema: jsonb(spec.outputSchema),
          bindings: jsonb(spec.bindings),
          ownership: jsonb(spec.ownership),
          outputFields: spec.outputFields,
          redactedFields: spec.redactedFields,
          dataResourceId: spec.dataResourceId,
          requestMapping: jsonb(spec.requestMapping),
          databaseOperation: jsonb(spec.databaseOperation),
          sqlText: spec.sqlText,
          rateLimitPerMinute: spec.rateLimitPerMinute,
          createdBy,
          createdAt: now,
        })
        .execute();
    });
    return id;
  }

  async publish(toolId: ID, versionId: ID, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('toolVersions')
      .set({ publishedAt: now })
      .where('id', '=', versionId)
      .execute();
    await this.#database.db
      .updateTable('tools')
      .set({ publishedVersionId: versionId, enabled: true, updatedAt: now })
      .where('id', '=', toolId)
      .execute();
  }

  published(): Promise<ToolDefinition[]> {
    return this.#definitions()
      .leftJoin('toolConnectors', 'toolConnectors.id', 'tools.connectorId')
      .whereRef('tools.publishedVersionId', '=', 'toolVersions.id')
      .where('tools.enabled', '=', true)
      .where((eb) =>
        eb.or([eb('tools.connectorId', 'is', null), eb('toolConnectors.active', '=', true)]),
      )
      .orderBy('tools.name')
      .execute();
  }

  #definitions() {
    return this.#database.db
      .selectFrom('toolVersions')
      .innerJoin('tools', 'tools.id', 'toolVersions.toolId')
      .selectAll('toolVersions')
      .select(['tools.name', 'tools.kind', 'tools.connectorId']);
  }
}

export class PgPendingActionRepository implements PendingActionRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async insert(action: PendingAction): Promise<void> {
    await this.#database.db.insertInto('pendingActions').values(action).execute();
  }

  async find(id: ID): Promise<PendingAction | null> {
    const row = await this.#database.db
      .selectFrom('pendingActions')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async lock(id: ID): Promise<PendingAction | null> {
    const row = await this.#database.db
      .selectFrom('pendingActions')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    return row ?? null;
  }

  async update(id: ID, changes: Partial<PendingAction>): Promise<void> {
    await this.#database.db
      .updateTable('pendingActions')
      .set(changes)
      .where('id', '=', id)
      .execute();
  }

  async list(
    filter: { status?: PendingActionStatus; ticketId?: ID },
    page: PageRequest,
  ): Promise<Page<PendingAction>> {
    let select = this.#database.db.selectFrom('pendingActions').selectAll();
    if (filter.status) select = select.where('status', '=', filter.status);
    if (filter.ticketId) select = select.where('ticketId', '=', filter.ticketId);
    if (page.cursor) select = select.where('id', '<', decodeCursor(page.cursor, 1)[0]!);
    const rows = await select
      .orderBy('id', 'desc')
      .limit(page.limit + 1)
      .execute();
    return toPage(rows, page.limit, (row) => [row.id]);
  }
}
