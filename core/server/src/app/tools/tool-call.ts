import type { ID } from '../../domain/ids.ts';
import type { Conversation } from '../../domain/conversation.ts';
import type { ActionCard } from '../../domain/pending-action.ts';
import type { ConnectorResult } from '../../domain/ports/tools.ts';
import type { Audience, Principal } from '../../domain/principal.ts';
import type { Procedure } from '../../domain/procedure.ts';
import type { ToolDefinition } from '../../domain/tool.ts';

/** What the gateway needs to know about the agent run behind a call. */
export interface RunContext {
  runId: ID;
  /** The conversation behind the run. Built-in tools may change it, such as its status. */
  conversation: Conversation;
  /** Tools of the profile; a call to any other one is refused. */
  toolIds: ReadonlySet<ID>;
  collectionIds: ID[];
  procedure: { procedure: Procedure; step: number } | null;
  /** Every enabled procedure of the profile, whose rules guard their tools. */
  procedures: readonly Procedure[];
  /**
   * Set for a simulation or a preview: no data changes.
   * Recorded results, when there are some, stand in for the host app.
   */
  rehearsal: { results: Record<string, unknown> | null } | null;
  /** True when the requester is away, such as for a ticket: they then get days to decide. */
  offline: boolean;
}

export interface ToolCallContext {
  principal: Principal;
  audience: Audience;
  definition: ToolDefinition;
  /** Arguments as the model wrote them, completed by the bindings. */
  args: Record<string, unknown>;
  run: RunContext | null;
  /** True once a person has confirmed this exact call. */
  confirmed: boolean;
}

/** What a policy step decides. A refusal carries a reason the agent can explain. */
export type PolicyVerdict =
  | { kind: 'continue' }
  | { kind: 'refuse'; reason: string; handover?: boolean; security?: boolean }
  | { kind: 'confirm'; needsApproval: boolean; needsStepUp: boolean };

export const CONTINUE: PolicyVerdict = { kind: 'continue' };

/** Builds a refusal. */
export function refuse(reason: string): PolicyVerdict {
  return { kind: 'refuse', reason };
}

/** One check of the pipeline, before the connector runs, after it, or both. */
export interface ToolPolicy {
  readonly name: string;
  before?(call: ToolCallContext): PolicyVerdict;
  /** May replace the result with a narrower one. */
  after?(call: ToolCallContext, result: ConnectorResult): PolicyVerdict;
}

/** How a call ended, as the runtime and the MCP endpoint see it. */
export type ToolOutcome =
  | { status: 'ok'; data: unknown; untrusted: boolean }
  | { status: 'refused'; reason: string; refusedBy: string; handover: boolean }
  | { status: 'failed'; reason: string; failure: string }
  | { status: 'pending'; action: ActionCard }
  | { status: 'client'; args: Record<string, unknown> };
