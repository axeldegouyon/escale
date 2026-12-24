import type { DatabaseOperation } from './data-policy.ts';
import type { ID } from './ids.ts';
import type { JsonObject, JsonSchema } from './json.ts';
import type { Localized } from './language.ts';
import type { Audience, Claim, Role } from './principal.ts';

export const RISKS = ['read', 'write', 'destructive'] as const;
export type Risk = (typeof RISKS)[number];

/** What a call needs before it runs, on top of the floors of its risk level. */
export const CONFIRMATIONS = ['none', 'requester', 'approval'] as const;
export type Confirmation = (typeof CONFIRMATIONS)[number];

export const TOOL_KINDS = ['builtin', 'http', 'database', 'client'] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

/** A parameter filled by Escale from the principal, hidden from the model. */
export interface Binding {
  parameter: string;
  claim: Claim;
}

/** An output value that must equal a claim of the principal. */
export interface OwnershipCheck {
  pointer: string;
  claim: Claim;
}

/** Where a value of an HTTP request comes from. It is data, never a template that runs code. */
export type MappedValue =
  | { arg: string }
  | { const: string | number | boolean | null }
  | { object: Record<string, MappedValue> };

export interface RequestMapping {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path below the base URL; `{name}` is replaced by the encoded argument. */
  path: string;
  query?: Record<string, MappedValue>;
  body?: MappedValue;
}

export interface ConfirmationTemplate {
  title: string;
  /** Sentence shown on the card; `{name}` is replaced by the argument. */
  body: string;
}

/** The part of a tool an administrator writes. */
export interface ToolSpec {
  title: string;
  description: string;
  audiences: Audience[];
  roles: Role[];
  risk: Risk;
  confirmation: Confirmation;
  confirmationTemplate: Localized<ConfirmationTemplate> | null;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema | null;
  bindings: Binding[];
  ownership: OwnershipCheck | null;
  outputFields: string[];
  redactedFields: string[];
  rateLimitPerMinute: number;
  requestMapping: RequestMapping | null;
  databaseOperation: DatabaseOperation | null;
  dataResourceId: ID | null;
  sqlText: string | null;
}

/** An immutable version of a tool. Every call, action and audit entry names the one it ran. */
export interface ToolDefinition extends ToolSpec {
  id: ID;
  toolId: ID;
  name: string;
  kind: ToolKind;
  connectorId: ID | null;
  version: number;
  createdAt: Date;
  publishedAt: Date | null;
}

export interface Tool {
  id: ID;
  name: string;
  kind: ToolKind;
  connectorId: ID | null;
  publishedVersionId: ID | null;
  enabled: boolean;
  updatedAt: Date;
}

/** A tool as an agent or an MCP client sees it. */
export interface ToolView {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
  };
}

/** Gives the properties of an object schema. */
export function schemaProperties(schema: JsonSchema): JsonObject {
  const properties = schema['properties'];
  return typeof properties === 'object' && properties !== null && !Array.isArray(properties)
    ? properties
    : {};
}

/** Input schema without the bound parameters, closed to unknown fields. */
export function visibleInputSchema(definition: ToolSpec): JsonSchema {
  const bound = new Set(definition.bindings.map((binding) => binding.parameter));
  const properties = Object.fromEntries(
    Object.entries(schemaProperties(definition.inputSchema)).filter(([name]) => !bound.has(name)),
  );
  const required = definition.inputSchema['required'];
  return {
    ...definition.inputSchema,
    type: 'object',
    properties,
    required: Array.isArray(required)
      ? required.filter((name) => typeof name === 'string' && !bound.has(name))
      : [],
    additionalProperties: false,
  };
}

/** Builds the view of a tool that leaves Escale: bound parameters are absent from it. */
export function viewOf(definition: ToolDefinition): ToolView {
  return {
    name: definition.name,
    title: definition.title,
    description: definition.description,
    inputSchema: visibleInputSchema(definition),
    annotations: {
      title: definition.title,
      readOnlyHint: definition.risk === 'read',
      destructiveHint: definition.risk === 'destructive',
      idempotentHint: definition.risk === 'read',
    },
  };
}

const NAME = /^[a-z][a-z0-9_]{2,63}$/;

/**
 * Lists why a tool cannot be published. An empty list means it can.
 * These floors hold whatever the administrator or the admin agent wrote.
 */
export function publicationProblems(
  name: string,
  kind: ToolKind,
  spec: ToolSpec,
  scope: 'owned' | 'public' | 'staff' | null = null,
): string[] {
  const problems: string[] = [];
  const parameters = schemaProperties(spec.inputSchema);
  if (!NAME.test(name)) problems.push('The name must be 3 to 64 lowercase letters, digits or _');
  if (spec.audiences.length === 0) problems.push('The tool needs at least one audience');
  if (spec.audiences.includes('admin') && spec.roles.length === 0) {
    problems.push('A tool for staff needs at least one role');
  }
  if (kind === 'client') {
    if (spec.risk !== 'read') problems.push('A client tool can only be read or change the page');
    return problems;
  }
  if (spec.audiences.includes('visitor') && spec.risk !== 'read' && kind !== 'builtin') {
    problems.push('A visitor tool can only read');
  }
  if (spec.audiences.includes('customer') && scope === null) {
    // A read tool also open to visitors is public by nature; any other one reaches customer data
    const isPublic = spec.risk === 'read' && spec.audiences.includes('visitor');
    if (!isPublic && spec.bindings.length === 0 && spec.ownership === null) {
      problems.push('A customer tool needs an identity binding or an ownership check');
    }
  }
  if (spec.audiences.includes('customer') && scope === 'staff') {
    problems.push('A staff resource cannot be opened to customers');
  }
  if (spec.audiences.includes('visitor') && scope !== null && scope !== 'public') {
    problems.push('Visitors can only read public resources');
  }
  for (const binding of spec.bindings) {
    if (!(binding.parameter in parameters)) {
      problems.push(`The bound parameter "${binding.parameter}" is not in the input schema`);
    }
    if (binding.claim.startsWith('customer.') && spec.audiences.includes('admin')) {
      problems.push(`The claim "${binding.claim}" does not exist for staff`);
    }
  }
  if (spec.risk === 'destructive' && spec.confirmation === 'none') {
    problems.push('A destructive tool always needs a confirmation');
  }
  if (spec.risk !== 'read' && spec.confirmationTemplate === null) {
    problems.push('A tool that changes data needs a confirmation template');
  }
  if (kind !== 'builtin' && spec.outputFields.length === 0) {
    problems.push('The output allow-list names no field');
  }
  return problems;
}
