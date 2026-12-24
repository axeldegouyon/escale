import {
  looksSecret,
  type DataPolicy,
  type DataResourceInput,
  type OwnershipHop,
  type SchemaSnapshot,
  type SnapshotTable,
} from '../../domain/data-policy.ts';

const CUSTOMER_TABLES = [
  'customers',
  'customer',
  'clients',
  'users',
  'user',
  'accounts',
  'members',
];
const CUSTOMER_KEYS = ['external_id', 'id', 'uuid', 'email'];
const CRITICAL =
  /(product|price|pricing|stock|inventory|payment|invoice|transaction|refund|tax|subscription|plan|catalog|categor)/i;
const CATALOG = /(product|catalog|categor|collection|variant|plan|article|faq|store)/i;
const IGNORED =
  /(migration|schema_|session|token|password|audit|log$|logs$|job|queue|cache|secret)/i;
const PERSONAL = /(email|phone|address|street|city|zip|postal|first_name|last_name|birth)/i;
const FILTERABLE =
  /(id$|_id$|number|status|state|name|title|sku|reference|created|date|category|price)/i;
const MAX_HOPS = 4;

/** Name of a table without its schema, usable as a label. */
function labelOf(table: string): string {
  return table
    .replace(/^.*\./, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9_]/g, '_')
    .slice(0, 40);
}

/** Finds the table of the host's customers. */
function customerTable(snapshot: SchemaSnapshot): SnapshotTable | undefined {
  for (const name of CUSTOMER_TABLES) {
    const table = snapshot.tables.find((item) => labelOf(item.name) === name);
    if (table) return table;
  }
  return undefined;
}

/** Finds the shortest chain of foreign keys from a table to the customer table. */
function ownershipPath(
  snapshot: SchemaSnapshot,
  from: SnapshotTable,
  target: string,
): OwnershipHop[] | null {
  let frontier: { table: SnapshotTable; path: OwnershipHop[] }[] = [{ table: from, path: [] }];
  const seen = new Set([from.name]);
  for (let depth = 0; depth < MAX_HOPS; depth += 1) {
    const next: typeof frontier = [];
    for (const { table, path } of frontier) {
      for (const key of table.foreignKeys) {
        const hop = {
          column: key.column,
          references: { table: key.table, column: key.references },
        };
        if (key.table === target) return [...path, hop];
        const reached = snapshot.tables.find((item) => item.name === key.table);
        if (!reached || seen.has(key.table)) continue;
        seen.add(key.table);
        next.push({ table: reached, path: [...path, hop] });
      }
    }
    frontier = next;
  }
  return null;
}

/**
 * Drafts a data policy from the schema alone: ownership from the foreign keys, secrets hidden,
 * critical tables protected. It only opens reads: writes are a decision of the administrator.
 */
export function suggestPolicy(snapshot: SchemaSnapshot): Pick<
  DataPolicy,
  'customerTable' | 'customerKeyColumn'
> & {
  resources: DataResourceInput[];
  notes: string[];
} {
  const notes: string[] = [];
  const customers = customerTable(snapshot);
  if (!customers) notes.push('No customer table was recognized: choose it before you publish.');
  const key =
    CUSTOMER_KEYS.find((name) => customers?.columns.some((column) => column.name === name)) ?? 'id';
  if (customers) {
    notes.push(
      `The host token's "sub" must hold the value of "${customers.name}.${key}" for each customer.`,
    );
  }
  const resources: DataResourceInput[] = [];
  for (const table of snapshot.tables) {
    if (IGNORED.test(labelOf(table.name))) {
      notes.push(`"${table.name}" was left out: it looks internal.`);
      continue;
    }
    const isCustomers = table.name === customers?.name;
    const path = isCustomers
      ? [{ column: key }]
      : customers
        ? ownershipPath(snapshot, table, customers.name)
        : null;
    const scope = path ? 'owned' : CATALOG.test(labelOf(table.name)) ? 'public' : 'staff';
    const audiences = (
      {
        owned: ['customer', 'admin'],
        public: ['visitor', 'customer', 'admin'],
        staff: ['admin'],
      } as const
    )[scope];
    const hidden = table.columns.filter((column) => looksSecret(column.name));
    if (hidden.length > 0) {
      const names = hidden.map((column) => column.name).join(', ');
      notes.push(`Hidden columns of "${table.name}": ${names}.`);
    }
    const visible = table.columns.filter((column) => !looksSecret(column.name));
    resources.push({
      tableName: table.name,
      label: labelOf(table.name),
      description: table.comment ?? `Rows of the table ${labelOf(table.name).replaceAll('_', ' ')}`,
      scope,
      ownershipPath: path,
      protected: CRITICAL.test(labelOf(table.name)),
      operations: Object.fromEntries(audiences.map((audience) => [audience, ['read']])),
      columns: visible.map((column) => ({
        name: column.name,
        read: [...audiences],
        write: [],
        filter: FILTERABLE.test(column.name) ? [...audiences] : [],
      })),
      redactedColumns: visible
        .filter((column) => PERSONAL.test(column.name))
        .map((column) => column.name),
    });
  }
  return { customerTable: customers?.name ?? '', customerKeyColumn: key, resources, notes };
}
