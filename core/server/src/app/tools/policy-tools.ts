import {
  columnsFor,
  operationsFor,
  tableOf,
  type DataPolicy,
  type DataResource,
  type PolicyColumn,
  type SnapshotTable,
} from '../../domain/data-policy.ts';
import type { JsonObject, JsonSchema } from '../../domain/json.ts';
import { AUDIENCES, type Audience } from '../../domain/principal.ts';
import type { Risk, ToolSpec } from '../../domain/tool.ts';

const MAX_ROWS_PER_ACTION = 50;
type Operation = 'find' | 'get' | 'update' | 'insert' | 'delete';

const TITLES: Record<Operation, { en: string; fr: string; verb: string }> = {
  find: { en: 'Search', fr: 'Rechercher', verb: 'Searches' },
  get: { en: 'Read', fr: 'Lire', verb: 'Reads one row of' },
  update: { en: 'Change', fr: 'Modifier', verb: 'Changes one row of' },
  insert: { en: 'Add', fr: 'Ajouter', verb: 'Adds a row to' },
  delete: { en: 'Delete', fr: 'Supprimer', verb: 'Deletes rows of' },
};

/** Gives the singular of an English label, for the tools that act on one row. */
export function singular(label: string): string {
  if (/ies$/.test(label)) return label.replace(/ies$/, 'y');
  if (/(ss|us|is)$/.test(label)) return label;
  if (/(x|ch|sh|s)es$/.test(label)) return label.replace(/es$/, '');
  return label.replace(/s$/, '');
}

/** JSON Schema of a value of a PostgreSQL type. */
function typeSchema(type: string): JsonObject {
  if (/^(smallint|integer|bigint)/.test(type)) return { type: 'integer' };
  if (/^(numeric|real|double)/.test(type)) return { type: ['number', 'string'] };
  if (/^boolean/.test(type)) return { type: 'boolean' };
  if (/^uuid/.test(type)) return { type: 'string', format: 'uuid' };
  if (/^date/.test(type)) return { type: 'string', format: 'date' };
  if (/^timestamp/.test(type)) return { type: 'string', maxLength: 40 };
  if (/\[\]$/.test(type)) return { type: 'array', maxItems: 100 };
  if (/^jsonb?/.test(type)) return {};
  const length = /^character varying\((\d+)\)/.exec(type)?.[1];
  return { type: 'string', maxLength: length ? Number(length) : 5_000 };
}

/** Schema of a column as an argument, with the constraints of the policy. */
function argumentSchema(table: SnapshotTable, column: PolicyColumn, writes: boolean): JsonObject {
  const info = table.columns.find((item) => item.name === column.name);
  const schema: JsonObject = {
    ...typeSchema(info?.type ?? 'text'),
    title: column.name.replaceAll('_', ' '),
    ...(column.description ? { description: column.description } : {}),
  };
  if (!writes) return schema;
  const { enum: values, maxLength, pattern, minimum, maximum } = column.constraints ?? {};
  return {
    ...schema,
    ...(values ? { enum: values } : {}),
    ...(maxLength === undefined ? {} : { maxLength }),
    ...(pattern === undefined ? {} : { pattern }),
    ...(minimum === undefined ? {} : { minimum }),
    ...(maximum === undefined ? {} : { maximum }),
  };
}

/** Arguments that name one row. */
function keySchemas(table: SnapshotTable): JsonObject {
  return Object.fromEntries(
    table.primaryKey.map((name) => [
      name,
      argumentSchema(table, { name, read: [], write: [], filter: [] }, false),
    ]),
  );
}

/** Arguments of a search: equality on each filter, text search and ranges where they make sense. */
function filterSchemas(table: SnapshotTable, columns: PolicyColumn[]): JsonObject {
  const properties: JsonObject = {};
  for (const column of columns) {
    const type = table.columns.find((item) => item.name === column.name)?.type ?? 'text';
    const schema = argumentSchema(table, column, false);
    properties[column.name] = schema;
    if (/^(text|character varying|citext)/.test(type)) {
      properties[`${column.name}_contains`] = { type: 'string', minLength: 1, maxLength: 200 };
    }
    if (/^(smallint|integer|bigint|numeric|real|double|date|timestamp)/.test(type)) {
      properties[`${column.name}_min`] = schema;
      properties[`${column.name}_max`] = schema;
    }
  }
  return properties;
}

/** Input schema of a generated tool for one audience. */
function inputSchema(
  operation: Operation,
  resource: DataResource,
  table: SnapshotTable,
  audience: Audience,
): JsonSchema {
  const keys = keySchemas(table);
  const writable = columnsFor(resource, audience, 'write');
  const changes = Object.fromEntries(
    writable.map((column) => [column.name, argumentSchema(table, column, true)]),
  );
  switch (operation) {
    case 'find':
      return {
        type: 'object',
        properties: {
          ...filterSchemas(table, columnsFor(resource, audience, 'filter')),
          limit: { type: 'integer', minimum: 1, maximum: 100 },
        },
      };
    case 'get':
      return { type: 'object', properties: keys, required: table.primaryKey };
    case 'insert': {
      const required = table.columns
        .filter((column) => column.name in changes && !column.nullable && !column.hasDefault)
        .map((column) => column.name);
      return { type: 'object', properties: changes, required };
    }
    default: {
      // Staff may name several rows, always by primary key and never by a free condition
      const rows = {
        type: 'array',
        minItems: 1,
        maxItems: MAX_ROWS_PER_ACTION,
        items: {
          type: 'object',
          properties: keys,
          required: table.primaryKey,
          additionalProperties: false,
        },
      };
      const target = audience === 'admin' ? { rows } : keys;
      return {
        type: 'object',
        properties: { ...target, ...(operation === 'update' ? changes : {}) },
        required: audience === 'admin' ? ['rows'] : table.primaryKey,
      };
    }
  }
}

/** Fields of a generated tool's result that go back to the agent. */
function outputFields(
  operation: Operation,
  resource: DataResource,
  table: SnapshotTable,
  audience: Audience,
): string[] {
  const readable = [
    ...new Set([
      ...table.primaryKey,
      ...columnsFor(resource, audience, 'read').map((column) => column.name),
    ]),
  ];
  const escape = (name: string): string => name.replaceAll('~', '~0').replaceAll('/', '~1');
  if (operation === 'find') return readable.map((name) => `/rows/*/${escape(name)}`);
  if (operation === 'get') return readable.map((name) => `/${escape(name)}`);
  if (operation === 'insert') return readable.map((name) => `/created/${escape(name)}`);
  return ['/updated', '/deleted', '/changes'];
}

/** Builds the specification of one generated tool. */
function toolSpec(
  operation: Operation,
  resource: DataResource,
  table: SnapshotTable,
  audiences: Audience[],
): ToolSpec {
  const audience = audiences[0]!;
  const risk: Risk =
    operation === 'delete'
      ? 'destructive'
      : operation === 'find' || operation === 'get'
        ? 'read'
        : 'write';
  const words = TITLES[operation];
  const subject = (operation === 'find' ? resource.label : singular(resource.label)).replaceAll(
    '_',
    ' ',
  );
  const written = columnsFor(resource, audience, 'write').map((column) => column.name);
  const readable = columnsFor(resource, audience, 'read').filter((column) => column.description);
  const meaning = readable.map((column) => `${column.name}: ${column.description}`).join('; ');
  const scope =
    resource.scope === 'owned' && audience !== 'admin' ? ' Only rows of the current customer.' : '';
  return {
    title: `${words.en} ${subject}`,
    description: `${words.verb} "${resource.label}": ${resource.description}.${scope}${
      meaning ? ` Columns: ${meaning}.` : ''
    }`.slice(0, 2_000),
    audiences,
    roles: audiences.includes('admin') ? (risk === 'read' ? ['admin', 'support'] : ['admin']) : [],
    risk,
    confirmation: risk === 'read' ? 'none' : 'requester',
    confirmationTemplate:
      risk === 'read'
        ? null
        : {
            en: {
              title: `${words.en} ${subject}`,
              body: `${words.en} the ${subject} as shown below.`,
            },
            fr: {
              title: `${words.fr} : ${subject}`,
              body: `${words.fr} « ${subject} » comme indiqué.`,
            },
          },
    inputSchema: inputSchema(operation, resource, table, audience),
    outputSchema: null,
    bindings: [],
    ownership: null,
    outputFields: outputFields(operation, resource, table, audience),
    // The trail keeps which columns changed, never their values
    redactedFields: [
      ...new Set([
        ...(operation === 'update' || operation === 'insert' ? written : []),
        ...resource.redactedColumns.flatMap((name) => [name, `${name}_contains`]),
      ]),
    ],
    rateLimitPerMinute: 30,
    requestMapping: null,
    databaseOperation: { operation },
    dataResourceId: resource.id,
    sqlText: null,
  };
}

const NAMES: Record<Operation, (label: string) => string> = {
  find: (label) => `find_${label}`,
  get: (label) => `get_${singular(label)}`,
  update: (label) => `update_${singular(label)}`,
  insert: (label) => `add_${singular(label)}`,
  delete: (label) => `delete_${singular(label)}`,
};

/**
 * Lists the tools a policy stands for. Audiences that see the same columns share one tool;
 * the others get their own, so that a schema never shows a column its audience cannot use.
 */
export function toolsOfPolicy(policy: DataPolicy): { name: string; spec: ToolSpec }[] {
  const tools: { name: string; spec: ToolSpec }[] = [];
  for (const resource of policy.resources) {
    const table = tableOf(policy.schemaSnapshot, resource.tableName);
    if (!table) continue;
    for (const operation of ['find', 'get', 'update', 'insert', 'delete'] as const) {
      const needed = operation === 'find' || operation === 'get' ? 'read' : operation;
      if (operation === 'get' && table.primaryKey.length === 0) continue;
      const groups = new Map<string, Audience[]>();
      for (const audience of AUDIENCES) {
        if (!operationsFor(resource, audience).includes(needed)) continue;
        if (needed === 'update' && columnsFor(resource, audience, 'write').length === 0) continue;
        const shape = JSON.stringify([
          inputSchema(operation, resource, table, audience),
          outputFields(operation, resource, table, audience),
        ]);
        groups.set(shape, [...(groups.get(shape) ?? []), audience]);
      }
      for (const [index, audiences] of [...groups.values()].entries()) {
        const suffix = index === 0 ? '' : `_for_${audiences[0]}`;
        tools.push({
          name: `${NAMES[operation](resource.label)}${suffix}`.slice(0, 64),
          spec: toolSpec(operation, resource, table, audiences),
        });
      }
    }
  }
  return tools;
}
