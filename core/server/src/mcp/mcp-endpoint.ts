import {
  createMcpHandler,
  inputRequired,
  ProtocolError,
  ProtocolErrorCode,
  Server,
  type CallToolResult,
  type InputRequiredResult,
} from '@modelcontextprotocol/server';
import type { SettingsReader } from '../app/admin/settings-reader.ts';
import type { ActionService } from '../app/tools/action-service.ts';
import type { ToolGateway } from '../app/tools/tool-gateway.ts';
import type { ToolOutcome } from '../app/tools/tool-call.ts';
import type { ID } from '../domain/ids.ts';
import type { ActionCard, PendingAction } from '../domain/pending-action.ts';
import type { Logger } from '../domain/ports/platform.ts';
import type { Principal } from '../domain/principal.ts';

const INSTRUCTIONS = `Tools of a support desk. A tool that changes data answers with a pending
action: nothing has changed until a person confirms or approves it in Escale.`;

interface Dependencies {
  gateway: ToolGateway;
  actions: ActionService;
  settings: SettingsReader;
  logger: Logger;
  version: string;
}

/**
 * Serves the tools of the gateway over the Model Context Protocol. Each request stands alone and
 * goes through the same policies as the agents, with the rights of its sender.
 */
export class McpEndpoint {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  /** Answers one request of a known requester. */
  handle(request: Request, principal: Principal): Promise<Response> {
    const { logger } = this.#deps;
    const handler = createMcpHandler(({ era }) => this.#serverFor(principal, era === 'modern'), {
      maxRequestBodySize: 1_000_000,
      responseMode: 'json',
      onerror: (error) => logger.warn('mcp request failed', { reason: error.message }),
    });
    return handler.fetch(request);
  }

  #serverFor(principal: Principal, asksForInput: boolean): Server {
    const { gateway, version } = this.#deps;
    const server = new Server(
      { name: 'escale', version },
      { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
    );
    server.setRequestHandler('tools/list', async () => ({
      tools: (await gateway.listTools(principal)).map((tool) => ({
        ...tool,
        inputSchema: { type: 'object' as const, ...tool.inputSchema },
      })),
    }));
    server.setRequestHandler('tools/call', async ({ params }, { mcpReq }) => {
      const visible = await gateway.listTools(principal);
      if (!visible.some((tool) => tool.name === params.name)) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${params.name}`);
      }
      const opensPages = asksForInput && Boolean(server.getClientCapabilities()?.elicitation?.url);
      const ask = (action: ActionCard): Promise<CallToolResult | InputRequiredResult> =>
        opensPages ? this.#askInEscale(action) : Promise.resolve(pendingResult(action));
      const waiting = mcpReq.requestState();
      // The client comes back after its question. Only Escale knows what the person decided.
      if (typeof waiting === 'string') {
        const action = await this.#deps.actions.get(principal, waiting as ID);
        const decided = decisionResult(action);
        return decided ?? ask(await gateway.card(action, principal, principal.language));
      }
      const outcome = await gateway.callTool(principal, params.name, params.arguments ?? {}, null);
      return outcome.status === 'pending' ? ask(outcome.action) : resultOf(outcome);
    });
    return server;
  }

  /** Asks the person to open the page where Escale shows the action and takes the decision. */
  async #askInEscale(action: ActionCard): Promise<CallToolResult | InputRequiredResult> {
    const { publicBaseUrl } = await this.#deps.settings.current();
    if (!publicBaseUrl) return pendingResult(action);
    return inputRequired({
      inputRequests: {
        decision: inputRequired.elicitUrl({
          message: `${action.title}\n${action.body}`,
          url: `${publicBaseUrl}/admin/#/actions/${action.id}`,
        }),
      },
      requestState: action.id,
    });
  }
}

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: value }], ...(isError ? { isError } : {}) };
}

/** Tells a client that cannot open a page that a person has to decide. */
function pendingResult({ id, title, body, status }: ActionCard): CallToolResult {
  const message = 'Nothing has changed yet: a person must confirm this action in Escale.';
  return text(JSON.stringify({ pending: { action_id: id, title, body, status }, message }));
}

/** Tells what became of an action, or `null` while nobody has decided. */
function decisionResult({ status, rejectedReason }: PendingAction): CallToolResult | null {
  switch (status) {
    case 'executed':
      return text('The action was confirmed and has run.');
    case 'failed':
      return text('The action was confirmed, but it failed.', true);
    case 'rejected':
      return text(`The action was refused.${rejectedReason ? ` ${rejectedReason}` : ''}`, true);
    case 'expired':
      return text('Nobody confirmed the action in time.', true);
    default:
      return null;
  }
}

/** Says what happened to a call in the terms of the protocol. */
function resultOf(outcome: Exclude<ToolOutcome, { status: 'pending' }>): CallToolResult {
  if (outcome.status === 'ok') return text(JSON.stringify(outcome.data));
  if (outcome.status === 'client') {
    return text('This tool runs in the page of the application only', true);
  }
  return text(outcome.reason, true);
}
