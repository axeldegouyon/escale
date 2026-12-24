import pg from 'pg';
import type { DataPolicy, DataResource } from '../../domain/data-policy.ts';
import { canonicalJson } from '../../domain/json.ts';
import type { ActionChange } from '../../domain/pending-action.ts';
import type { Logger, SecretBox } from '../../domain/ports/platform.ts';
import {
  ConnectorError,
  type ConnectorCall,
  type ConnectorPreview,
  type ConnectorRepository,
  type ConnectorResult,
  type DataPolicyRepository,
  type ToolConnector,
  type ToolConnectorConfig,
} from '../../domain/ports/tools.ts';
import { bindNamedParameters, SqlBuilder, type SqlQuery } from './sql-builder.ts';

/** Errors of PostgreSQL that mean the host's schema is not the one of the policy. */
const SCHEMA_ERRORS = new Set(['42P01', '42703', '42883', '42804', '3F000']);

export interface HostDatabaseOptions {
  /** Longest time a statement may run on the host database. */
  timeoutSeconds: number;
  /** Connections of this instance, for each connector and each role. */
  poolSize: number;
  /** Most rows a tool gives back. */
  maxRows: number;
}

type Row = Record<string, unknown>;

/** Opens a stored connection string. */
export function databaseUrl(
  connector: ToolConnectorConfig,
  role: 'read' | 'write',
  box: SecretBox,
): string {
  const sealed =
    role === 'read' ? connector.readDatabaseUrlEncrypted : connector.writeDatabaseUrlEncrypted;
  if (!sealed) throw new ConnectorError('unavailable', 'The tool is unavailable');
  return box
    .open(sealed, `tool_connectors.${role}_database_url_encrypted:${connector.id}`)
    .toString();
}

/** Shows the test bench each statement that runs on the host database. */
function traced(client: pg.PoolClient, trace: (request: unknown) => void): pg.PoolClient {
  const copy = Object.create(client) as pg.PoolClient;
  const query = async (statement: pg.QueryConfig): Promise<pg.QueryResult> => {
    trace({ sql: statement.text, values: statement.values ?? [] });
    return client.query(statement);
  };
  copy.query = query as never;
  return copy;
}

/** Reads and changes the host app's PostgreSQL, only through what the published policy allows. */
export class DatabaseConnector implements ToolConnector {
  readonly #connectors: ConnectorRepository;
  readonly #policies: DataPolicyRepository;
  readonly #box: SecretBox;
  readonly #logger: Logger;
  readonly #options: HostDatabaseOptions;
  readonly #pools = new Map<string, { version: number; pool: pg.Pool }>();

  constructor(
    connectors: ConnectorRepository,
    policies: DataPolicyRepository,
    box: SecretBox,
    logger: Logger,
    options: HostDatabaseOptions,
  ) {
    this.#connectors = connectors;
    this.#policies = policies;
    this.#box = box;
    this.#logger = logger;
    this.#options = options;
  }

  async invoke(call: ConnectorCall): Promise<ConnectorResult> {
    const operation = call.definition.databaseOperation?.operation;
    const connector = await this.#connector(call);
    if (operation === 'query') {
      const query = bindNamedParameters(call.definition.sqlText ?? '', call.args);
      const rows = await this.#transaction(connector, 'read', call, (client) => run(client, query));
      return done({ rows: rows.slice(0, this.#options.maxRows) });
    }
    const { builder, resource } = await this.#builder(call);
    if (operation === 'find') {
      const { limit, ...filters } = call.args;
      const query = builder.select(
        filters,
        this.#options.maxRows,
        typeof limit === 'number' ? limit : undefined,
      );
      const rows = await this.#transaction(connector, 'read', call, (client) => run(client, query));
      return done({ rows });
    }
    if (operation === 'get') {
      const query = builder.selectByKey(call.args);
      const rows = await this.#transaction(connector, 'read', call, (client) => run(client, query));
      if (!rows[0]) throw new ConnectorError('not_found', 'Not found');
      return done(rows[0]);
    }
    return this.#transaction(connector, 'write', call, async (client) => {
      if (operation === 'insert') return this.#insert(client, builder, call);
      if (operation === 'update' || operation === 'delete') {
        return this.#change(client, builder, resource, call, operation);
      }
      throw new ConnectorError('unavailable', 'The tool is unavailable');
    });
  }

  async preview(call: ConnectorCall): Promise<ConnectorPreview> {
    const operation = call.definition.databaseOperation?.operation;
    if (operation !== 'update' && operation !== 'delete') return { changes: [], rowHash: null };
    const connector = await this.#connector(call);
    const { builder } = await this.#builder(call);
    const { keys, changes } = split(call.args, builder.primaryKey);
    const rows = await this.#transaction(connector, 'read', call, (client) =>
      readRows(client, builder, keys, false),
    );
    return {
      rowHash: this.#hash(rows),
      changes: rows.flatMap((row) =>
        describeChanges(row, changes, builder, operation, rows.length),
      ),
    };
  }

  /** Closes the connections to the host databases. */
  async close(): Promise<void> {
    await Promise.all([...this.#pools.values()].map(({ pool }) => pool.end()));
  }

  /** Changes or removes rows, provided that they are still as the requester saw them. */
  async #change(
    client: pg.PoolClient,
    builder: SqlBuilder,
    _resource: DataResource,
    call: ConnectorCall,
    operation: 'update' | 'delete',
  ): Promise<ConnectorResult> {
    const { keys, changes } = split(call.args, builder.primaryKey);
    const before = await readRows(client, builder, keys, true);
    if (call.rowHash && !this.#hash(before).equals(call.rowHash)) {
      throw new ConnectorError('changed', 'The data has changed since it was shown');
    }
    const described: ActionChange[] = [];
    for (const [index, key] of keys.entries()) {
      const query = operation === 'update' ? builder.update(key, changes) : builder.delete(key);
      const result = await client.query(query);
      if (result.rowCount !== 1) throw new ConnectorError('not_found', 'Not found');
      if (operation === 'update') {
        // Read again within the scope: a row that would leave its owner is not changed
        const moved = Object.fromEntries(
          builder.primaryKey.map((name) => [name, changes[name] ?? key[name]]),
        );
        const [visible] = await run(client, builder.selectByKey(moved));
        if (!visible) throw new ConnectorError('not_found', 'Not found');
      }
      described.push(...describeChanges(before[index]!, changes, builder, operation, keys.length));
    }
    // The previous values let the agent propose the reverse change in the same conversation
    return done({ [operation === 'update' ? 'updated' : 'deleted']: keys, changes: described });
  }

  async #insert(
    client: pg.PoolClient,
    builder: SqlBuilder,
    call: ConnectorCall,
  ): Promise<ConnectorResult> {
    const [row] = await run(client, builder.insert(call.args));
    // Read again within the scope: a row linked to another customer is undone
    const [visible] = row ? await run(client, builder.selectByKey(row)) : [];
    if (!visible) throw new ConnectorError('not_found', 'Not found');
    return done({ created: visible });
  }

  #hash(rows: Row[]): Buffer {
    return this.#box.hash(canonicalJson(JSON.parse(JSON.stringify(rows))), 'host-rows');
  }

  async #connector(call: ConnectorCall): Promise<ToolConnectorConfig> {
    const connector = await this.#connectors.find(call.definition.connectorId!);
    if (!connector?.active) throw new ConnectorError('unavailable', 'The tool is unavailable');
    return connector;
  }

  async #builder(call: ConnectorCall): Promise<{ builder: SqlBuilder; resource: DataResource }> {
    const found = await this.#policies.findResource(call.definition.dataResourceId!);
    if (!found) throw new ConnectorError('unavailable', 'The tool is unavailable');
    await this.#assertCurrent(found.policy, call);
    const { policy, resource } = found;
    return { resource, builder: new SqlBuilder(policy, resource, call.principal, call.audience) };
  }

  /** An action confirmed under a policy that was replaced since must not run. */
  async #assertCurrent(policy: DataPolicy, call: ConnectorCall): Promise<void> {
    const published = await this.#policies.published(policy.connectorId);
    if (published && published.id !== policy.id && call.idempotencyKey) {
      throw new ConnectorError('outdated', 'This tool has changed since the action was proposed');
    }
  }

  async #transaction<T>(
    connector: ToolConnectorConfig,
    role: 'read' | 'write',
    call: ConnectorCall,
    work: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    let client: pg.PoolClient;
    try {
      client = await this.#pool(connector, role).connect();
    } catch (error) {
      this.#logger.warn('host database unavailable', { connectorId: connector.id, role });
      throw new ConnectorError('unavailable', 'The tool is unavailable', null, error);
    }
    let broken = false;
    try {
      await client.query(role === 'read' ? 'BEGIN READ ONLY' : 'BEGIN');
      await client.query({
        text: `SELECT set_config('statement_timeout', $1, true),
          set_config('escale.customer_id', $2, true),
          set_config('escale.principal_kind', $3, true),
          set_config('escale.staff_id', $4, true),
          set_config('escale.request_id', $5, true)`,
        values: [
          String(this.#options.timeoutSeconds * 1000),
          call.principal.kind === 'customer' ? call.principal.externalId : '',
          call.principal.kind,
          call.principal.kind === 'staff' ? call.principal.id : '',
          call.runId ?? '',
        ],
      });
      const result = await work(call.trace ? traced(client, call.trace) : client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => (broken = true));
      throw this.#explain(error, connector);
    } finally {
      client.release(broken);
    }
  }

  /** Turns an error of the host database into one the agent can explain, without any detail. */
  #explain(error: unknown, connector: ToolConnectorConfig): ConnectorError {
    if (error instanceof ConnectorError) return error;
    const code = (error as { code?: string }).code ?? '';
    this.#logger.warn('host database refused a statement', { connectorId: connector.id, code });
    if (SCHEMA_ERRORS.has(code)) {
      return new ConnectorError('outdated', 'The tool is unavailable', null, error);
    }
    // 22: wrong data, 23: broken constraint
    if (code.startsWith('22') || code.startsWith('23')) {
      return new ConnectorError('rejected', 'The application refused these values', null, error);
    }
    return new ConnectorError('unavailable', 'The tool is unavailable', null, error);
  }

  #pool(connector: ToolConnectorConfig, role: 'read' | 'write'): pg.Pool {
    const key = `${connector.id}:${role}`;
    const version = connector.updatedAt.getTime();
    const known = this.#pools.get(key);
    if (known?.version === version) return known.pool;
    void known?.pool.end();
    const pool = new pg.Pool({
      connectionString: databaseUrl(connector, role, this.#box),
      max: this.#options.poolSize,
      connectionTimeoutMillis: Math.min(connector.timeoutMs, 5_000),
      query_timeout: this.#options.timeoutSeconds * 1000 + 1_000,
      idleTimeoutMillis: 30_000,
      application_name: 'escale-connector',
      // Numbers and dates keep the exact text of the database: no rounding, no time zone shift
      types: { getTypeParser: (oid) => parserOf(oid) },
    });
    pool.on('error', () => this.#logger.warn('host database connection lost', { role }));
    this.#pools.set(key, { version, pool });
    return pool;
  }
}

/** Keeps the default parsing except for dates, which stay ISO text. */
function parserOf(oid: number): (value: string) => unknown {
  if (oid === 1082) return (value) => value;
  if (oid === 1114 || oid === 1184) {
    return (value) => {
      const text = value.replace(' ', 'T');
      return oid === 1184 ? new Date(value).toISOString() : text;
    };
  }
  return pg.types.getTypeParser(oid) as (value: string) => unknown;
}

/** Runs one statement through the extended protocol, which accepts a single statement only. */
async function run(client: pg.PoolClient, query: SqlQuery): Promise<Row[]> {
  const config: pg.QueryConfig & { queryMode: 'extended' } = { ...query, queryMode: 'extended' };
  return (await client.query<Row>(config)).rows;
}

/** Reads every named row, in order. @throws ConnectorError when one of them is out of reach. */
async function readRows(
  client: pg.PoolClient,
  builder: SqlBuilder,
  keys: Row[],
  lock: boolean,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (const key of keys) {
    const [row] = await run(client, builder.selectByKey(key, lock));
    if (!row) throw new ConnectorError('not_found', 'Not found');
    rows.push(row);
  }
  return rows;
}

/** Separates the rows an action names from the values it changes. */
function split(
  args: Record<string, unknown>,
  primaryKey: readonly string[],
): { keys: Row[]; changes: Row } {
  if (Array.isArray(args['rows'])) {
    const { rows, ...changes } = args;
    return { keys: rows as Row[], changes };
  }
  const isKey = (name: string): boolean => primaryKey.includes(name);
  const pick = (keep: (name: string) => boolean): Row =>
    Object.fromEntries(Object.entries(args).filter(([name]) => keep(name)));
  return { keys: [pick(isKey)], changes: pick((name) => !isKey(name)) };
}

/** Lists the values before and after a change. A column the requester cannot read stays hidden. */
function describeChanges(
  row: Row,
  changes: Row,
  builder: SqlBuilder,
  operation: 'update' | 'delete',
  count: number,
): ActionChange[] {
  const key = builder.primaryKey.map((column) => String(row[column])).join(', ');
  const label = (field: string): string => (count > 1 ? `${key}: ${field}` : field);
  if (operation === 'delete') {
    return Object.entries(row).map(([field, before]) => ({
      field: label(field),
      before,
      after: null,
    }));
  }
  return Object.entries(changes).map(([field, after]) => ({
    field: label(field),
    before: Object.hasOwn(row, field) ? row[field] : '•••',
    after,
  }));
}

/** Builds the result of a statement: rows of the host are always untrusted text. */
function done(data: unknown): ConnectorResult {
  return { data, status: null, untrusted: true };
}
