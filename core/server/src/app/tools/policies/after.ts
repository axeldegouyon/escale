import { pickPointers, valuesAt } from '../../../domain/json.ts';
import type { ConnectorResult } from '../../../domain/ports/tools.ts';
import { claimOf } from '../../../domain/principal.ts';
import type { JsonSchemas } from '../json-schemas.ts';
import {
  CONTINUE,
  refuse,
  type PolicyVerdict,
  type ToolCallContext,
  type ToolPolicy,
} from '../tool-call.ts';

const MAX_RESULT_BYTES = 16 * 1024;

/** Step 7: the result belongs to the requester. Another customer's data is dropped, not shown. */
export class OwnershipPolicy implements ToolPolicy {
  readonly name = 'ownership';

  after(call: ToolCallContext, result: ConnectorResult): PolicyVerdict {
    const check = call.definition.ownership;
    // Staff may read any customer's data
    if (!check || call.audience === 'admin') return CONTINUE;
    const expected = claimOf(call.principal, check.claim, call.run?.conversation.id);
    if (expected === undefined) return refuse('This tool needs a signed-in requester');
    const owners = valuesAt(result.data, check.pointer);
    if (owners.length === 0 && check.pointer.includes('*')) return CONTINUE;
    const owned = owners.length > 0 && owners.every((owner) => String(owner) === expected);
    return owned ? CONTINUE : { kind: 'refuse', reason: 'Not found', security: true };
  }
}

/** Step 8: only the fields of the allow-list go back to the agent, within a size limit. */
export class OutputPolicy implements ToolPolicy {
  readonly name = 'output';
  readonly #schemas: JsonSchemas;

  constructor(schemas: JsonSchemas) {
    this.#schemas = schemas;
  }

  after(call: ToolCallContext, result: ConnectorResult): PolicyVerdict {
    const { outputSchema, outputFields, kind } = call.definition;
    if (outputSchema && this.#schemas.problems(outputSchema, result.data).length > 0) {
      return refuse('The answer of the application has an unexpected format');
    }
    // The built-in tools choose their own fields
    if (kind !== 'builtin') result.data = pickPointers(result.data, outputFields) ?? null;
    if (Buffer.byteLength(JSON.stringify(result.data ?? null)) > MAX_RESULT_BYTES) {
      return refuse('The result is too large: ask for something more precise');
    }
    return CONTINUE;
  }
}
