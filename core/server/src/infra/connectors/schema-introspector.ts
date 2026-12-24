import pg from 'pg';
import type { DataOperation, SchemaSnapshot, SnapshotTable } from '../../domain/data-policy.ts';
import { DomainError } from '../../domain/errors.ts';
import type { SecretBox } from '../../domain/ports/platform.ts';
import type { SchemaIntrospector, ToolConnectorConfig } from '../../domain/ports/tools.ts';
import { databaseUrl } from './database-connector.ts';

const TIMEOUT_MS = 10_000;

const TABLES = `
  SELECT c.oid, CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS name,
    obj_description(c.oid, 'pg_class') AS comment,
    coalesce((SELECT json_agg(json_build_object('name', a.attname,
        'type', format_type(a.atttypid, a.atttypmod), 'nullable', NOT a.attnotnull,
        'hasDefault', a.atthasdef OR a.attidentity <> '') ORDER BY a.attnum)
      FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped), '[]') AS columns,
    coalesce((SELECT json_agg(a.attname ORDER BY k.position)
      FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, position)
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
      WHERE i.indrelid = c.oid AND i.indisprimary), '[]') AS primary_key,
    coalesce((SELECT json_agg(json_build_object('column', a.attname,
        'table', CASE WHEN fn.nspname = 'public' THEN f.relname ELSE fn.nspname || '.' || f.relname END,
        'references', fa.attname))
      FROM pg_constraint k
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.conkey[1]
      JOIN pg_class f ON f.oid = k.confrelid JOIN pg_namespace fn ON fn.oid = f.relnamespace
      JOIN pg_attribute fa ON fa.attrelid = f.oid AND fa.attnum = k.confkey[1]
      WHERE k.conrelid = c.oid AND k.contype = 'f' AND cardinality(k.conkey) = 1), '[]') AS foreign_keys
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm') AND NOT c.relispartition
    AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
  ORDER BY name LIMIT 1000`;

const GRANTS = `
  SELECT CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS name,
    has_any_column_privilege(c.oid, 'SELECT') AS can_read,
    has_any_column_privilege(c.oid, 'UPDATE') AS can_update,
    has_any_column_privilege(c.oid, 'INSERT') AS can_insert,
    has_table_privilege(c.oid, 'DELETE') AS can_delete
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm') AND NOT c.relispartition
    AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'`;

interface GrantRow {
  name: string;
  can_read: boolean;
  can_update: boolean;
  can_insert: boolean;
  can_delete: boolean;
}

/** Reads the system catalogs of the host database: its schema and the rights of each role. */
export class PgSchemaIntrospector implements SchemaIntrospector {
  readonly #box: SecretBox;

  constructor(box: SecretBox) {
    this.#box = box;
  }

  async snapshot(connector: ToolConnectorConfig): Promise<SchemaSnapshot> {
    const tables = await this.#query(connector, 'read', async (client) => {
      const { rows } = await client.query<{
        name: string;
        comment: string | null;
        columns: SnapshotTable['columns'];
        primary_key: string[];
        foreign_keys: SnapshotTable['foreignKeys'];
      }>(TABLES);
      return rows.map((row) => ({
        name: row.name,
        comment: row.comment,
        columns: row.columns,
        primaryKey: row.primary_key,
        foreignKeys: row.foreign_keys,
      }));
    });
    const roles = connector.writeDatabaseUrlEncrypted
      ? (['read', 'write'] as const)
      : (['read'] as const);
    const grants: SchemaSnapshot['grants'] = [];
    for (const role of roles) {
      const { rows } = await this.#query(connector, role, (client) =>
        client.query<GrantRow>(GRANTS),
      );
      for (const row of rows) {
        const operations: DataOperation[] = [];
        if (row.can_read) operations.push('read');
        if (row.can_update) operations.push('update');
        if (row.can_insert) operations.push('insert');
        if (row.can_delete) operations.push('delete');
        if (operations.length > 0) grants.push({ role, table: row.name, operations });
      }
    }
    return { tables, grants };
  }

  async #query<T>(
    connector: ToolConnectorConfig,
    role: 'read' | 'write',
    work: (client: pg.Client) => Promise<T>,
  ): Promise<T> {
    const client = new pg.Client({
      connectionString: databaseUrl(connector, role, this.#box),
      connectionTimeoutMillis: 5_000,
      query_timeout: TIMEOUT_MS,
      application_name: 'escale-introspection',
    });
    client.on('error', () => undefined);
    try {
      await client.connect();
      return await work(client);
    } catch (error) {
      throw new DomainError('unavailable', `The host database refused the ${role} connection`, {
        reason: (error as { code?: string }).code ?? 'connection_failed',
      });
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}
