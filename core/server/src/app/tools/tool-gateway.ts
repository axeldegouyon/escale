import type { Conversation } from '../../domain/conversation.ts';
import type { ID } from '../../domain/ids.ts';
import { DomainError, notFound } from '../../domain/errors.ts';
import type { ActionCard, ActionChange, PendingAction } from '../../domain/pending-action.ts';
import type { Clock, Logger, SecretBox } from '../../domain/ports/platform.ts';
import type { CounterRepository } from '../../domain/ports/admin.ts';
import {
  ConnectorError,
  type ConnectorCall,
  type ConnectorResult,
  type ToolConnector,
  type ToolRepository,
} from '../../domain/ports/tools.ts';
import { audienceOf, type Audience, type Principal } from '../../domain/principal.ts';
import { viewOf, type ToolDefinition, type ToolKind, type ToolView } from '../../domain/tool.ts';
import { renderCard } from './action-card.ts';
import { hashArguments, type ActionService } from './action-service.ts';
import { auditActor, type AuditService } from './audit-service.ts';
import { isVisible } from './policies/before.ts';
import type { RunContext, ToolCallContext, ToolOutcome, ToolPolicy } from './tool-call.ts';

/** What the test bench wants to see on the way. */
interface Bench {
  onRequest: (request: unknown) => void;
  onResult: (result: ConnectorResult) => void;
}

/** What each side sees of a test: the host app, Escale and the agent. */
export interface ToolTest {
  outcome: ToolOutcome;
  requests: unknown[];
  raw: unknown;
  status: number | null;
}

interface Dependencies {
  tools: ToolRepository;
  policies: readonly ToolPolicy[];
  connectors: ReadonlyMap<ToolKind, ToolConnector>;
  actions: ActionService;
  audit: AuditService;
  counters: CounterRepository;
  box: SecretBox;
  clock: Clock;
  logger: Logger;
}

const REDACTED = '[redacted]';

/** The single entry for listing and calling tools: every check of the security boundary is here. */
export class ToolGateway {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  /** Lists the tools a principal may use, within the ones of a profile when it is given. */
  async listTools(principal: Principal, toolIds?: ReadonlySet<ID>): Promise<ToolView[]> {
    const audience = audienceOf(principal);
    const definitions = await this.#deps.tools.published();
    return definitions
      .filter((definition) => !toolIds || toolIds.has(definition.toolId))
      .filter((definition) => isVisible({ principal, audience, definition }))
      .map((definition) => viewOf(definition));
  }

  /** Calls a tool by its name through every check. A refusal is an outcome, not an error. */
  async callTool(
    principal: Principal,
    name: string,
    args: Record<string, unknown>,
    run: RunContext | null,
  ): Promise<ToolOutcome> {
    const definition = (await this.#deps.tools.published()).find((tool) => tool.name === name);
    if (!definition) {
      return {
        status: 'refused',
        reason: 'This tool does not exist',
        refusedBy: 'visibility',
        handover: false,
      };
    }
    return this.#run(
      {
        principal,
        audience: audienceOf(principal),
        definition,
        args: { ...args },
        run,
        confirmed: false,
      },
      null,
    );
  }

  /**
   * Checks what the host page returned for a tool of the page, like the result of any tool.
   * The page runs in the browser of the requester, so nothing it returns is trusted.
   */
  async clientResult(
    principal: Principal,
    name: string,
    args: Record<string, unknown>,
    data: unknown,
  ): Promise<ToolOutcome> {
    const definition = (await this.#deps.tools.published()).find((tool) => tool.name === name);
    if (definition?.kind !== 'client') {
      return { status: 'failed', reason: 'This tool was disabled', failure: 'disabled' };
    }
    const audience = audienceOf(principal);
    const call = { principal, audience, definition, args, run: null, confirmed: false };
    const result: ConnectorResult = { data, status: null, untrusted: true };
    return (
      (await this.#checkResult(call, result)) ?? {
        status: 'ok',
        data: result.data,
        untrusted: true,
      }
    );
  }

  /**
   * Runs a confirmed action, once, with the version and the arguments that were shown.
   * @param principal the requester of the action, never the person who approved it.
   */
  async execute(
    action: PendingAction,
    principal: Principal,
    conversation: Conversation | null = null,
  ): Promise<ToolOutcome> {
    const { tools, actions, counters } = this.#deps;
    const definition = await tools.findVersion(action.toolVersionId);
    const args = actions.argumentsOf(action);
    if (!definition || !args) throw notFound('Action');
    const tool = await tools.find(definition.toolId);
    let outcome: ToolOutcome;
    if (tool?.enabled) {
      outcome = await this.#run(
        {
          principal,
          audience: audienceOf(principal),
          definition,
          args,
          run: null,
          confirmed: true,
        },
        action,
        conversation,
      );
    } else {
      outcome = { status: 'failed', reason: 'This tool was disabled', failure: 'disabled' };
    }
    const succeeded = outcome.status === 'ok';
    await actions.finish(action.id, succeeded, definition.name);
    await counters.add(succeeded ? 'actions_executed' : 'actions_failed', definition.name);
    return outcome;
  }

  /** Renders the card of an action, with the current values it would change. */
  async card(action: PendingAction, principal: Principal, language: string): Promise<ActionCard> {
    const definition = await this.#deps.tools.findVersion(action.toolVersionId);
    if (!definition) throw notFound('Action');
    const args = this.#deps.actions.argumentsOf(action);
    let changes: ActionChange[] = [];
    if (args) {
      const call = { principal, audience: audienceOf(principal), definition, args };
      // Without the current values the card still shows every argument
      changes = await this.#preview({ ...call, run: null, confirmed: true }).then(
        (preview) => preview.changes,
        () => [],
      );
    }
    return renderCard(action, definition, args, changes, language);
  }

  /** Runs a definition, published or not, on the test bench and shows what each side sees. */
  async testRun(
    definition: ToolDefinition,
    principal: Principal,
    audience: Audience,
    args: Record<string, unknown>,
  ): Promise<ToolTest> {
    const requests: unknown[] = [];
    let raw: { data: unknown; status: number | null } = { data: null, status: null };
    const call = {
      principal,
      audience,
      definition,
      args: { ...args },
      run: null,
      confirmed: false,
    };
    const outcome = await this.#run(call, null, null, {
      onRequest: (request) => requests.push(request),
      onResult: (result) => {
        raw = { data: structuredClone(result.data), status: result.status };
      },
    });
    return { outcome, requests, raw: raw.data, status: raw.status };
  }

  /** Sends a call through the policies, its connector and the policies on its result. */
  async #run(
    call: ToolCallContext,
    action: PendingAction | null,
    conversation: Conversation | null = null,
    bench: Bench | null = null,
  ): Promise<ToolOutcome> {
    const started = performance.now();
    let status: number | null = null;
    const end = async (
      outcome: ToolOutcome,
      refusedBy: string | null = null,
    ): Promise<ToolOutcome> => {
      const test = bench !== null || Boolean(call.run?.rehearsal);
      await this.#record(call, action, outcome, refusedBy, status, started, test);
      return outcome;
    };

    for (const policy of this.#deps.policies) {
      const verdict = policy.before?.(call) ?? { kind: 'continue' };
      if (verdict.kind === 'refuse') {
        const { reason, handover = false } = verdict;
        return end({ status: 'refused', reason, refusedBy: policy.name, handover }, policy.name);
      }
      if (verdict.kind === 'confirm') {
        // The test bench has asked its own confirmation, and a rehearsal changes nothing
        if (bench || call.run?.rehearsal) continue;
        return this.#propose(call, verdict, end);
      }
    }
    if (call.definition.kind === 'client') return end({ status: 'client', args: call.args });

    let result: ConnectorResult;
    try {
      result = await this.#invoke(call, action, conversation, bench);
      status = result.status;
      bench?.onResult(result);
    } catch (error) {
      if (error instanceof ConnectorError) status = error.status;
      return end(this.#failure(error, call.definition));
    }
    const refusal = await this.#checkResult(call, result);
    if (refusal) return end(refusal, refusal.refusedBy);
    return end({ status: 'ok', data: result.data, untrusted: result.untrusted });
  }

  /** Runs the policies on a result, which they may filter. Gives the refusal, if any. */
  async #checkResult(
    call: ToolCallContext,
    result: ConnectorResult,
  ): Promise<Extract<ToolOutcome, { status: 'refused' }> | null> {
    for (const policy of this.#deps.policies) {
      const verdict = policy.after?.(call, result) ?? { kind: 'continue' };
      if (verdict.kind !== 'refuse') continue;
      if (verdict.security) await this.#securityEvent(call, policy.name);
      return { status: 'refused', reason: verdict.reason, refusedBy: policy.name, handover: false };
    }
    return null;
  }

  async #propose(
    call: ToolCallContext,
    verdict: { needsApproval: boolean; needsStepUp: boolean },
    end: (outcome: ToolOutcome) => Promise<ToolOutcome>,
  ): Promise<ToolOutcome> {
    const { actions, counters } = this.#deps;
    let preview: { changes: ActionChange[]; rowHash: Buffer | null };
    try {
      preview = await this.#preview(call);
    } catch (error) {
      return end(this.#failure(error, call.definition));
    }
    const action = await actions.propose({
      toolVersionId: call.definition.id,
      principal: call.principal,
      args: call.args,
      runId: call.run?.runId ?? null,
      ticketId: call.run?.conversation.ticketId ?? null,
      offline: call.run?.offline ?? false,
      rowHash: preview.rowHash,
      needsApproval: verdict.needsApproval,
      needsStepUp: verdict.needsStepUp,
    });
    await counters.add('actions_proposed', call.definition.name);
    const { language } = call.principal;
    const card = renderCard(action, call.definition, call.args, preview.changes, language);
    return end({ status: 'pending', action: card });
  }

  async #invoke(
    call: ToolCallContext,
    action: PendingAction | null,
    conversation: Conversation | null,
    bench: Bench | null,
  ): Promise<ConnectorResult> {
    const connector = this.#deps.connectors.get(call.definition.kind);
    const request = {
      ...this.#connectorCall(call, action, conversation),
      ...(bench ? { trace: bench.onRequest } : {}),
    };
    const rehearsal = call.run?.rehearsal;
    if (rehearsal) {
      const { name, risk } = call.definition;
      const recorded = rehearsal.results?.[name];
      if (recorded !== undefined) {
        return { data: structuredClone(recorded), status: null, untrusted: true };
      }
      const rehearsed = await connector?.rehearse?.(request);
      if (rehearsed) return rehearsed;
      if (risk !== 'read') {
        return { data: { rehearsal: 'Nothing was changed' }, status: null, untrusted: false };
      }
      // A simulation never reaches the host app: what was not recorded does not exist
      if (rehearsal.results) throw new ConnectorError('not_found', 'Not found');
    }
    if (!connector) throw new ConnectorError('unavailable', 'This tool cannot run here');
    return connector.invoke(request);
  }

  async #preview(
    call: ToolCallContext,
  ): Promise<{ changes: ActionChange[]; rowHash: Buffer | null }> {
    const connector = this.#deps.connectors.get(call.definition.kind);
    if (!connector?.preview) return { changes: [], rowHash: null };
    return connector.preview(this.#connectorCall(call, null, null));
  }

  #connectorCall(
    call: ToolCallContext,
    action: PendingAction | null,
    conversation: Conversation | null,
  ): ConnectorCall {
    return {
      definition: call.definition,
      args: call.args,
      principal: call.principal,
      audience: call.audience,
      idempotencyKey: action?.idempotencyKey ?? null,
      rowHash: action?.rowHash ?? null,
      conversation: call.run?.conversation ?? conversation,
      collectionIds: call.run?.collectionIds ?? [],
      ticketId: call.run?.conversation.ticketId ?? action?.ticketId ?? null,
      runId: call.run?.runId ?? action?.runId ?? null,
    };
  }

  /** Turns an error into an outcome the agent can explain, without any internal detail. */
  #failure(error: unknown, definition: ToolDefinition): ToolOutcome {
    if (error instanceof ConnectorError) {
      return { status: 'failed', reason: error.message, failure: error.failure };
    }
    if (error instanceof DomainError) {
      return { status: 'failed', reason: error.message, failure: error.code };
    }
    this.#deps.logger.error('tool failed', {
      tool: definition.name,
      reason: error instanceof Error ? error.message.slice(0, 300) : 'unknown error',
    });
    return { status: 'failed', reason: 'The tool is unavailable', failure: 'unavailable' };
  }

  async #securityEvent(call: ToolCallContext, policy: string): Promise<void> {
    this.#deps.logger.warn('security: result of another customer dropped', {
      tool: call.definition.name,
      policy,
    });
    await this.#deps.audit.record(auditActor(call.principal), 'security.foreign_result', {
      kind: 'tool',
      id: call.definition.toolId,
    });
  }

  async #record(
    call: ToolCallContext,
    action: PendingAction | null,
    outcome: ToolOutcome,
    refusedBy: string | null,
    connectorStatus: number | null,
    started: number,
    test: boolean,
  ): Promise<void> {
    const { audit, counters, box } = this.#deps;
    const { definition, principal } = call;
    const hidden = new Set(definition.redactedFields);
    // Only the declared parameters are kept: a refused call may hold anything else
    const known = Object.keys(
      (definition.inputSchema['properties'] ?? {}) as Record<string, unknown>,
    );
    const redacted = Object.fromEntries(
      known
        .filter((name) => call.args[name] !== undefined)
        .map((name) => [name, hidden.has(name) ? REDACTED : call.args[name]]),
    );
    await audit.recordToolCall({
      toolVersionId: definition.id,
      runId: call.run?.runId ?? action?.runId ?? null,
      pendingActionId: outcome.status === 'pending' ? outcome.action.id : (action?.id ?? null),
      audience: call.audience,
      principalKind: principal.kind,
      principalId: principal.kind === 'visitor' ? null : principal.id,
      argumentsRedacted: redacted,
      argumentsHash: hashArguments(call.args, box),
      outcome:
        outcome.status === 'ok' || outcome.status === 'client' ? 'succeeded' : outcome.status,
      refusedBy,
      connectorStatus,
      durationMs: Math.round(performance.now() - started),
      test,
    });
    if (!test) await counters.add(`tool_calls_${outcome.status}`, definition.name);
  }
}
