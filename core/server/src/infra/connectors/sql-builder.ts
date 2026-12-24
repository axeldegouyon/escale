import {
  columnsFor,
  tableOf,
  type DataPolicy,
  type DataResource,
  type SnapshotTable,
} from '../../domain/data-policy.ts';
import { ConnectorError } from '../../domain/ports/tools.ts';
import type { Audience, Principal } from '../../domain/principal.ts';

export interface SqlQuery {
  text: string;
  values: unknown[];
}

const DEFAULT_ROWS = 20;
const TEXT_TYPES = /^(text|character varying|character|citext|name)/;
const ORDERED_TYPES = /^(smallint|integer|bigint|numeric|real|double|date|timestamp|time)/;

/** Quotes an identifier; a dot separates the schema from the table. */
function quote(identifier: string): string {
  return identifier
    .split('.')
    .map((part) => `"${part.replaceAll('"', '""')}"`)
    .join('.');
}

/** Tells whether a column type can be searched as text. */
export function isTextType(type: string): boolean {
  return TEXT_TYPES.test(type);
}

/** Tells whether a column type has an order, so that a range makes sense. */
export function isOrderedType(type: string): boolean {
  return ORDERED_TYPES.test(type);
}

/**
 * Builds the only SQL that reaches the host database, from a data policy.
 * Identifiers come from the schema snapshot and are quoted; values are always bound.
 */
export class SqlBuilder {
  readonly #policy: DataPolicy;
  readonly #resource: DataResource;
  readonly #table: SnapshotTable;
  readonly #principal: Principal;
  readonly #audience: Audience;

  /** @throws ConnectorError when the policy names a table that is not in its snapshot. */
  constructor(
    policy: DataPolicy,
    resource: DataResource,
    principal: Principal,
    audience: Audience,
  ) {
    const table = tableOf(policy.schemaSnapshot, resource.tableName);
    if (!table) throw new ConnectorError('outdated', 'The tool is unavailable');
    this.#policy = policy;
    this.#resource = resource;
    this.#table = table;
    this.#principal = principal;
    this.#audience = audience;
  }

  get primaryKey(): readonly string[] {
    return this.#table.primaryKey;
  }

  /** Columns the principal reads, always with the primary key. */
  readable(): string[] {
    const columns = columnsFor(this.#resource, this.#audience, 'read').map((column) => column.name);
    return [...new Set([...this.#table.primaryKey, ...columns])];
  }

  /**
   * Selects the rows that match the filters, within the scope of the principal.
   * @param maxRows most rows the installation lets a search return, whatever its limit.
   */
  select(filters: Record<string, unknown>, maxRows: number, limit = DEFAULT_ROWS): SqlQuery {
    const values: unknown[] = [];
    const conditions = [this.#scope('t', values), ...this.#filters(filters, values)];
    const order = this.#table.primaryKey.map((column) => `t.${quote(column)} DESC`).join(', ');
    return {
      text:
        `SELECT ${this.#columns(this.readable())} FROM ${quote(this.#table.name)} t` +
        ` WHERE ${conditions.join(' AND ')}` +
        (order === '' ? '' : ` ORDER BY ${order}`) +
        ` LIMIT ${Math.min(Math.max(1, Math.trunc(limit)), maxRows)}`,
      values,
    };
  }

  /** Selects one row by its primary key, within the scope of the principal. */
  selectByKey(key: Record<string, unknown>, lock = false): SqlQuery {
    const values: unknown[] = [];
    const conditions = [this.#scope('t', values), ...this.#key(key, values)];
    return {
      text:
        `SELECT ${this.#columns(this.readable())} FROM ${quote(this.#table.name)} t` +
        ` WHERE ${conditions.join(' AND ')}${lock ? ' FOR UPDATE OF t' : ''}`,
      values,
    };
  }

  /** Changes one row by its primary key, within the scope of the principal. */
  update(key: Record<string, unknown>, changes: Record<string, unknown>): SqlQuery {
    const values: unknown[] = [];
    const assignments = Object.entries(changes).map(([column, value]) => {
      this.#assertWritable(column);
      return `${quote(column)} = $${values.push(value)}`;
    });
    if (assignments.length === 0)
      throw new ConnectorError('rejected', 'There is nothing to change');
    const conditions = [this.#scope('t', values), ...this.#key(key, values)];
    return {
      text:
        `UPDATE ${quote(this.#table.name)} t SET ${assignments.join(', ')}` +
        ` WHERE ${conditions.join(' AND ')} RETURNING ${this.#columns(this.readable())}`,
      values,
    };
  }

  /** Adds one row. A row a customer owns directly is given to them, whatever the arguments say. */
  insert(row: Record<string, unknown>): SqlQuery {
    const values: unknown[] = [];
    const columns: string[] = [];
    const expressions: string[] = [];
    const owner = this.#owner(values);
    if (owner) {
      columns.push(quote(owner.column));
      expressions.push(owner.expression);
    }
    for (const [column, value] of Object.entries(row)) {
      if (column === owner?.column) continue;
      this.#assertWritable(column);
      columns.push(quote(column));
      expressions.push(`$${values.push(value)}`);
    }
    if (columns.length === 0) throw new ConnectorError('rejected', 'There is nothing to add');
    return {
      text:
        `INSERT INTO ${quote(this.#table.name)} AS t (${columns.join(', ')})` +
        ` VALUES (${expressions.join(', ')}) RETURNING ${this.#columns(this.readable())}`,
      values,
    };
  }

  /** Removes one row by its primary key, within the scope of the principal. */
  delete(key: Record<string, unknown>): SqlQuery {
    const values: unknown[] = [];
    const conditions = [this.#scope('t', values), ...this.#key(key, values)];
    return {
      text: `DELETE FROM ${quote(this.#table.name)} t WHERE ${conditions.join(' AND ')}`,
      values,
    };
  }

  #columns(names: string[]): string {
    return names.map((name) => `t.${quote(name)}`).join(', ');
  }

  /** Condition every statement carries: which rows this principal may reach. */
  #scope(alias: string, values: unknown[]): string {
    const { scope, ownershipPath } = this.#resource;
    // Staff reach every customer's rows, with the confirmations of the gateway
    if (this.#audience === 'admin' || scope === 'public') return 'true';
    if (scope !== 'owned' || this.#principal.kind !== 'customer' || !ownershipPath?.length) {
      return 'false';
    }
    const owner = `$${values.push(this.#principal.externalId)}`;
    return this.#ownedBy(alias, this.#table, ownershipPath, owner, 0);
  }

  /** Follows the ownership path, one nested EXISTS per foreign key, down to the customer key. */
  #ownedBy(
    alias: string,
    table: SnapshotTable,
    path: readonly { column: string; references?: { table: string; column: string } }[],
    owner: string,
    depth: number,
  ): string {
    const [hop, ...rest] = path;
    if (!hop) {
      // The path has reached the customer table: its key names the customer
      return `${alias}.${quote(this.#known(table, this.#policy.customerKeyColumn))}::text = ${owner}`;
    }
    const column = `${alias}.${quote(this.#known(table, hop.column))}`;
    if (!hop.references) return `${column}::text = ${owner}`;
    const next = tableOf(this.#policy.schemaSnapshot, hop.references.table);
    if (!next) throw new ConnectorError('outdated', 'The tool is unavailable');
    const inner = `o${depth}`;
    return (
      `EXISTS (SELECT 1 FROM ${quote(next.name)} ${inner}` +
      ` WHERE ${inner}.${quote(this.#known(next, hop.references.column))} = ${column}` +
      ` AND ${this.#ownedBy(inner, next, rest, owner, depth + 1)})`
    );
  }

  /** Value of the ownership column of a new row, when the row is linked directly to the customer. */
  #owner(values: unknown[]): { column: string; expression: string } | null {
    const { scope, ownershipPath: path } = this.#resource;
    const principal = this.#principal;
    if (scope !== 'owned' || principal.kind !== 'customer' || path?.length !== 1) return null;
    const { column, references } = path[0]!;
    const owner = `$${values.push(principal.externalId)}`;
    if (!references) return { column, expression: owner };
    const customers = quote(this.#policy.customerTable);
    return {
      column,
      expression:
        `(SELECT c.${quote(references.column)} FROM ${customers} c` +
        ` WHERE c.${quote(this.#policy.customerKeyColumn)}::text = ${owner})`,
    };
  }

  #key(key: Record<string, unknown>, values: unknown[]): string[] {
    if (this.#table.primaryKey.length === 0) {
      throw new ConnectorError('outdated', 'The tool is unavailable');
    }
    return this.#table.primaryKey.map((column) => {
      if (key[column] === undefined) throw new ConnectorError('rejected', `"${column}" is missing`);
      return `t.${quote(column)} = $${values.push(key[column])}`;
    });
  }

  /** Conditions from the arguments: equality, or `_contains`, `_min` and `_max` on a column. */
  #filters(filters: Record<string, unknown>, values: unknown[]): string[] {
    const allowed = new Set(
      columnsFor(this.#resource, this.#audience, 'filter').map((column) => column.name),
    );
    return Object.entries(filters).map(([name, value]) => {
      if (allowed.has(name)) return `t.${quote(name)} = $${values.push(value)}`;
      const [, column = '', operator] = /^(.+)_(contains|min|max)$/.exec(name) ?? [];
      if (!allowed.has(column))
        throw new ConnectorError('rejected', `"${name}" cannot be filtered`);
      if (operator === 'contains') {
        const pattern = `%${String(value).replaceAll(/[\\%_]/g, (character) => `\\${character}`)}%`;
        return `t.${quote(column)}::text ILIKE $${values.push(pattern)}`;
      }
      return `t.${quote(column)} ${operator === 'min' ? '>=' : '<='} $${values.push(value)}`;
    });
  }

  #assertWritable(column: string): void {
    const writable = columnsFor(this.#resource, this.#audience, 'write');
    if (this.#resource.protected || !writable.some((item) => item.name === column)) {
      throw new ConnectorError('rejected', `"${column}" cannot be changed`);
    }
    this.#known(this.#table, column);
  }

  /** Accepts only the columns of the snapshot. */
  #known(table: SnapshotTable, column: string): string {
    if (!table.columns.some((item) => item.name === column)) {
      throw new ConnectorError('outdated', 'The tool is unavailable');
    }
    return column;
  }
}

/**
 * Turns the `:name` parameters of a saved query into bound values.
 * Text, quoted names, comments and casts are left as they are.
 */
export function bindNamedParameters(sqlText: string, args: Record<string, unknown>): SqlQuery {
  const values: unknown[] = [];
  const positions = new Map<string, number>();
  const pattern =
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\/|::|:([a-zA-Z_][a-zA-Z0-9_]*)/g;
  const text = sqlText.replaceAll(pattern, (match, name: string | undefined) => {
    if (!name) return match;
    let position = positions.get(name);
    if (!position) {
      position = values.push(args[name] ?? null);
      positions.set(name, position);
    }
    return `$${position}`;
  });
  return { text, values };
}

/** Says why a saved query is refused, or `null` when it is a single read. */
export function savedQueryProblem(sqlText: string): string | null {
  const bare = sqlText
    .replaceAll(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, "''")
    .replaceAll(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
    .trim();
  if (!/^(select|with)\b/i.test(bare)) return 'The query must start with SELECT or WITH';
  if (bare.replace(/;\s*$/, '').includes(';')) return 'Only one statement is allowed';
  if (/\$[a-zA-Z_]*\$/.test(bare)) return 'Dollar-quoted text is not allowed';
  if (/\b(insert|update|delete|merge|into|set_config)\b/i.test(bare))
    return 'The query must only read';
  return null;
}
