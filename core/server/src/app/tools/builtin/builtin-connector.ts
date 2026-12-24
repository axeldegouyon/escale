import type { JsonObject, JsonSchema } from '../../../domain/json.ts';
import type { Localized } from '../../../domain/language.ts';
import {
  ConnectorError,
  type ConnectorCall,
  type ConnectorPreview,
  type ConnectorResult,
  type ToolConnector,
} from '../../../domain/ports/tools.ts';
import type { ConfirmationTemplate, ToolSpec } from '../../../domain/tool.ts';

/** A tool that Escale itself provides, as a thin wrapper over an application service. */
export interface BuiltinTool {
  name: string;
  spec: ToolSpec;
  /** True when the result holds text that others wrote. */
  untrusted?: boolean;
  run(call: ConnectorCall): Promise<unknown>;
  preview?(call: ConnectorCall): Promise<ConnectorPreview>;
  /** Result during a preview or a simulation, without any change to the data. */
  rehearse?(call: ConnectorCall): Promise<unknown> | unknown;
}

const NO_DATA_SOURCE = {
  requestMapping: null,
  databaseOperation: null,
  dataResourceId: null,
  sqlText: null,
} as const;

/** Writes the specification of a built-in tool; the fields left out keep the strictest value. */
export function builtinSpec(
  spec: Pick<ToolSpec, 'title' | 'description' | 'audiences'> &
    Partial<Omit<ToolSpec, 'inputSchema' | 'confirmationTemplate'>> & {
      input?: JsonObject;
      /** Parameters the model may leave out. */
      optional?: string[];
      card?: Localized<ConfirmationTemplate>;
    },
): ToolSpec {
  const { input = {}, optional = [], card = null, ...values } = spec;
  const inputSchema: JsonSchema = {
    type: 'object',
    properties: input,
    required: Object.keys(input).filter((name) => !optional.includes(name)),
    additionalProperties: false,
  };
  return {
    roles: [],
    risk: 'read',
    confirmation: 'none',
    confirmationTemplate: card,
    inputSchema,
    outputSchema: null,
    bindings: [],
    ownership: null,
    outputFields: [],
    redactedFields: [],
    rateLimitPerMinute: 30,
    ...NO_DATA_SOURCE,
    ...values,
  };
}

/** Runs the built-in tools. They register late, since they use services that use the gateway. */
export class BuiltinConnector implements ToolConnector {
  readonly #tools = new Map<string, BuiltinTool>();

  /** Adds tools to the registry. */
  register(tools: readonly BuiltinTool[]): void {
    for (const tool of tools) this.#tools.set(tool.name, tool);
  }

  /** Lists the tools, for their publication at startup. */
  list(): BuiltinTool[] {
    return [...this.#tools.values()];
  }

  async invoke(call: ConnectorCall): Promise<ConnectorResult> {
    const tool = this.#find(call);
    return { data: await tool.run(call), status: null, untrusted: tool.untrusted ?? false };
  }

  async preview(call: ConnectorCall): Promise<ConnectorPreview> {
    const tool = this.#find(call);
    return tool.preview ? tool.preview(call) : { changes: [], rowHash: null };
  }

  async rehearse(call: ConnectorCall): Promise<ConnectorResult | null> {
    const tool = this.#find(call);
    if (!tool.rehearse) return null;
    return { data: await tool.rehearse(call), status: null, untrusted: tool.untrusted ?? false };
  }

  #find(call: ConnectorCall): BuiltinTool {
    const tool = this.#tools.get(call.definition.name);
    if (!tool) throw new ConnectorError('unavailable', 'This tool is no longer part of Escale');
    return tool;
  }
}
