import type { ID } from './ids.ts';
import type { Audience } from './principal.ts';

export const DATA_OPERATIONS = ['read', 'update', 'insert', 'delete'] as const;
export type DataOperation = (typeof DATA_OPERATIONS)[number];

/** What a generated tool does on its resource. */
export interface DatabaseOperation {
  operation: 'find' | 'get' | 'update' | 'insert' | 'delete' | 'query';
}

export interface ColumnConstraints {
  enum?: (string | number)[];
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
}

export interface PolicyColumn {
  name: string;
  description?: string;
  read: Audience[];
  write: Audience[];
  filter: Audience[];
  constraints?: ColumnConstraints;
}

/** One hop from a table towards the host's customer table. */
export interface OwnershipHop {
  column: string;
  /** Table and column the hop leads to; absent on the last hop, which holds the customer key. */
  references?: { table: string; column: string };
}

export interface DataResource {
  id: ID;
  tableName: string;
  label: string;
  description: string;
  scope: 'owned' | 'public' | 'staff';
  ownershipPath: OwnershipHop[] | null;
  protected: boolean;
  operations: Partial<Record<Audience, DataOperation[]>>;
  columns: PolicyColumn[];
  redactedColumns: string[];
}

export type DataResourceInput = Omit<DataResource, 'id'>;

export interface SnapshotColumn {
  name: string;
  type: string;
  nullable: boolean;
  hasDefault: boolean;
}

export interface SnapshotTable {
  name: string;
  comment: string | null;
  primaryKey: string[];
  columns: SnapshotColumn[];
  foreignKeys: { column: string; table: string; references: string }[];
}

/** The host's schema, and what each role of the connector can do on it. */
export interface SchemaSnapshot {
  tables: SnapshotTable[];
  grants: { role: 'read' | 'write'; table: string; operations: DataOperation[] }[];
}

/** What a database connector may reach. */
export interface DataPolicy {
  id: ID;
  connectorId: ID;
  version: number;
  customerTable: string;
  customerKeyColumn: string;
  schemaSnapshot: SchemaSnapshot;
  resources: DataResource[];
  createdAt: Date;
  publishedAt: Date | null;
}

const SECRET_COLUMN =
  /pass(word|wd)?|hash|salt|token|secret|(^|_)key($|_)|api_?key|card|iban|cvv|totp/i;

/** Tells whether a column name looks like a secret, which no policy can make readable. */
export function looksSecret(column: string): boolean {
  return SECRET_COLUMN.test(column);
}

/** Finds a table of the snapshot. */
export function tableOf(snapshot: SchemaSnapshot, name: string): SnapshotTable | undefined {
  return snapshot.tables.find((table) => table.name === name);
}

/** Lists the columns an audience may read, write or filter on. */
export function columnsFor(
  resource: DataResourceInput,
  audience: Audience,
  use: 'read' | 'write' | 'filter',
): PolicyColumn[] {
  return resource.columns.filter((column) => column[use].includes(audience));
}

/** Lists the operations an audience has on a resource, after the floors. */
export function operationsFor(resource: DataResourceInput, audience: Audience): DataOperation[] {
  const granted = resource.operations[audience] ?? [];
  return granted.filter((operation) => {
    if (resource.protected && operation !== 'read') return false;
    if (audience === 'visitor') return operation === 'read' && resource.scope === 'public';
    if (audience === 'customer') {
      if (resource.scope === 'staff' || operation === 'delete') return false;
      return operation === 'read' || resource.scope === 'owned';
    }
    return true;
  });
}

/**
 * Lists why a policy cannot be published against the host's schema.
 * An empty list means it can.
 */
export function policyProblems(
  policy: Pick<DataPolicy, 'customerTable' | 'customerKeyColumn'> & {
    resources: DataResourceInput[];
  },
  snapshot: SchemaSnapshot,
): string[] {
  const problems: string[] = [];
  const customers = tableOf(snapshot, policy.customerTable);
  if (!customers) problems.push(`The customer table "${policy.customerTable}" does not exist`);
  else if (!customers.columns.some((column) => column.name === policy.customerKeyColumn)) {
    problems.push(`The customer key "${policy.customerKeyColumn}" does not exist`);
  }
  const labels = new Set<string>();
  for (const resource of policy.resources) {
    const where = `"${resource.label}"`;
    if (labels.has(resource.label)) problems.push(`Two resources are named ${where}`);
    labels.add(resource.label);
    const table = tableOf(snapshot, resource.tableName);
    if (!table) {
      problems.push(`${where}: the table "${resource.tableName}" does not exist`);
      continue;
    }
    const known = new Set(table.columns.map((column) => column.name));
    for (const column of resource.columns) {
      if (!known.has(column.name)) {
        problems.push(`${where}: the column "${column.name}" does not exist`);
      }
      if (looksSecret(column.name) && (column.read.length > 0 || column.filter.length > 0)) {
        problems.push(`${where}: the column "${column.name}" looks secret and cannot be readable`);
      }
      if (resource.protected && column.write.length > 0) {
        problems.push(`${where} is protected: the column "${column.name}" cannot be writable`);
      }
    }
    const requested = Object.entries(resource.operations) as [Audience, DataOperation[]][];
    for (const [audience, operations] of requested) {
      const allowed = operationsFor(resource, audience);
      for (const operation of operations) {
        if (!allowed.includes(operation)) {
          problems.push(`${where}: ${audience} cannot have the operation "${operation}"`);
        }
      }
      // Without a primary key, such as on a view, rows can be searched but not named
      const names = operations.some(
        (operation) => operation === 'update' || operation === 'delete',
      );
      if (names && table.primaryKey.length === 0) {
        problems.push(`${where}: the table has no primary key`);
      }
    }
    if (resource.scope === 'owned') problems.push(...ownershipProblems(resource, policy, snapshot));
  }
  return problems;
}

/** Checks that an ownership path goes from the table to the customer key, hop by hop. */
function ownershipProblems(
  resource: DataResourceInput,
  policy: { customerTable: string; customerKeyColumn: string },
  snapshot: SchemaSnapshot,
): string[] {
  const where = `"${resource.label}"`;
  const path = resource.ownershipPath;
  if (!path || path.length === 0) return [`${where}: an owned resource needs an ownership path`];
  let table = resource.tableName;
  for (const [index, hop] of path.entries()) {
    const current = tableOf(snapshot, table);
    if (!current?.columns.some((column) => column.name === hop.column)) {
      return [`${where}: the ownership column "${table}.${hop.column}" does not exist`];
    }
    if (!hop.references) {
      if (index !== path.length - 1) return [`${where}: the ownership path stops too early`];
      return [];
    }
    table = hop.references.table;
    const target = tableOf(snapshot, table);
    if (!target?.columns.some((column) => column.name === hop.references?.column)) {
      return [`${where}: the ownership path leads to an unknown column of "${table}"`];
    }
  }
  if (table !== policy.customerTable) {
    return [`${where}: the ownership path does not reach the customer table`];
  }
  return [];
}

/** Lists where the roles of the connector can do more than the policy allows. */
export function grantWarnings(
  policy: { resources: DataResourceInput[] },
  snapshot: SchemaSnapshot,
): string[] {
  const warnings: string[] = [];
  for (const grant of snapshot.grants) {
    const resource = policy.resources.find((item) => item.tableName === grant.table);
    const allowed = new Set(
      resource
        ? (['visitor', 'customer', 'admin'] as const).flatMap((audience) =>
            operationsFor(resource, audience),
          )
        : [],
    );
    const extra = grant.operations.filter((operation) =>
      grant.role === 'read'
        ? operation !== 'read'
        : operation !== 'read' && !allowed.has(operation),
    );
    if (extra.length > 0) {
      const what = resource?.protected ? 'protected table' : 'table';
      warnings.push(
        `The ${grant.role} role can ${extra.join(', ')} on the ${what} "${grant.table}", which the policy does not allow`,
      );
    }
  }
  return warnings;
}

/** Lists the differences between two snapshots that break the resources of a policy. */
export function schemaDrift(policy: DataPolicy, current: SchemaSnapshot): Map<ID, string> {
  const broken = new Map<ID, string>();
  for (const resource of policy.resources) {
    const before = tableOf(policy.schemaSnapshot, resource.tableName);
    const now = tableOf(current, resource.tableName);
    if (!now) {
      broken.set(resource.id, `The table "${resource.tableName}" is gone`);
      continue;
    }
    for (const { name } of resource.columns) {
      const column = now.columns.find((item) => item.name === name);
      const known = before?.columns.find((item) => item.name === name);
      if (!column) broken.set(resource.id, `The column "${name}" is gone`);
      else if (known && known.type !== column.type) {
        broken.set(resource.id, `The column "${name}" changed type`);
      }
    }
    if (before && before.primaryKey.join() !== now.primaryKey.join()) {
      broken.set(resource.id, 'The primary key changed');
    }
  }
  return broken;
}
