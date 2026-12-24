import type { EscaleClient } from './client.ts';
import { EscaleError } from './errors.ts';
import type { AgentEvent, AgentEventOf, Conversation, Schemas } from './types.ts';

/** Runs a tool of the page. What it returns goes back to the agent. */
export type ClientTool = (args: Record<string, unknown>) => unknown;

export interface ChatOptions {
  language?: string;
  /** A ticket of the customer to go on with. */
  ticketId?: string;
  /** For an administrator: tries a version of an agent without changing any data. */
  preview?: { agentVersionId: string; customerId?: string };
  /** What the agent can do in the page, by name. */
  tools?: Readonly<Record<string, ClientTool>>;
}

/** What to keep to open the conversation again after a reload. The state is sealed by the server. */
export interface SavedChat {
  state: string;
  conversation: Conversation;
}

type ChatStreamId = 'sendMessage' | 'sendToolResult' | 'confirmAction' | 'cancelAction';

/**
 * A conversation with an agent. The server keeps nothing of it: this object holds its sealed state,
 * and sends it back with each message. One message is sent at a time.
 */
export class Chat {
  readonly #client: EscaleClient;
  readonly #tools: Readonly<Record<string, ClientTool>>;
  #state: string;
  #conversation: Conversation;
  #busy = false;

  private constructor(client: EscaleClient, saved: SavedChat, tools: ChatOptions['tools'] = {}) {
    this.#client = client;
    this.#tools = tools;
    this.#state = saved.state;
    this.#conversation = saved.conversation;
  }

  /** Opens a new conversation. */
  static async start(client: EscaleClient, options: ChatOptions = {}): Promise<Chat> {
    const { tools, ...body } = options;
    return new Chat(client, await client.call('startConversation', { body }), tools);
  }

  /** Goes on with a conversation that was kept with {@link Chat.save}. */
  static restore(client: EscaleClient, saved: SavedChat, tools?: ChatOptions['tools']): Chat {
    return new Chat(client, saved, tools);
  }

  get conversation(): Conversation {
    return this.#conversation;
  }

  /** Gives what is needed to go on with this conversation later, for 24 hours at most. */
  save(): SavedChat {
    return { state: this.#state, conversation: this.#conversation };
  }

  /** Sends a message and gives the events of the answer, as they come. */
  send(
    text: string,
    options: { attachmentIds?: string[]; signal?: AbortSignal } = {},
  ): AsyncGenerator<AgentEvent> {
    const { attachmentIds = [], signal } = options;
    return this.#run('sendMessage', { text, attachmentIds }, undefined, signal);
  }

  /**
   * Confirms an action the agent proposed: it runs, then the agent goes on.
   * An error with the code `step_up_required` asks for a new proof of identity first.
   */
  confirm(actionId: string, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    return this.#run('confirmAction', {}, { id: actionId }, signal);
  }

  /** Refuses an action the agent proposed. The agent goes on without it. */
  cancel(actionId: string, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    return this.#run('cancelAction', {}, { id: actionId }, signal);
  }

  /** Answers "Did this solve it?". */
  async answerResolution(solved: boolean): Promise<Conversation> {
    const body = { state: this.#state, solved };
    this.#keep(await this.#client.call('answerResolution', { body }));
    return this.#conversation;
  }

  /** Passes the conversation to a person, even when no agent answers. */
  async requestHandover(reason?: string): Promise<{ ticketId: string; ticketLabel: string }> {
    const body = { state: this.#state, ...(reason ? { reason } : {}) };
    const answer = await this.#client.call('requestHandover', { body });
    this.#keep(answer);
    return { ticketId: answer.ticketId, ticketLabel: answer.ticketLabel };
  }

  /** Rates one answer of the agent. */
  async rate(messageId: string, helpful: boolean, comment?: string): Promise<void> {
    const body = { state: this.#state, messageId, helpful, ...(comment ? { comment } : {}) };
    await this.#client.call('rateAnswer', { body });
  }

  async *#run(
    operation: ChatStreamId,
    body: Record<string, unknown>,
    path: { id: string } | undefined,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<AgentEvent> {
    // Two answers at once would each hold half of the conversation
    if (this.#busy) throw new Error('The conversation is waiting for an answer');
    this.#busy = true;
    try {
      const calls = yield* this.#read(operation, body, path, signal);
      for (let call = calls.shift(); call; call = calls.shift()) {
        const result = { callId: call.callId, ...(await this.#runTool(call)) };
        calls.push(...(yield* this.#read('sendToolResult', result, undefined, signal)));
      }
    } finally {
      this.#busy = false;
    }
  }

  /** Reads one answer. @returns the tools of the page the agent waits for. */
  async *#read(
    operation: ChatStreamId,
    body: Record<string, unknown>,
    path: { id: string } | undefined,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<AgentEvent, AgentEventOf<'client_tool'>[]> {
    const request = {
      body: { ...body, state: this.#state },
      ...(path ? { path } : {}),
      ...(signal ? { signal } : {}),
    };
    const calls: AgentEventOf<'client_tool'>[] = [];
    let ended = false;
    for await (const event of this.#client.stream(operation, request as never)) {
      if (event.type === 'state') this.#keep(event);
      if (event.type === 'client_tool') calls.push(event);
      if (event.type === 'done' || event.type === 'error') ended = true;
      yield event;
    }
    if (!ended) throw new EscaleError({ title: 'The connection was lost' });
    return calls;
  }

  async #runTool({
    name,
    args,
  }: AgentEventOf<'client_tool'>): Promise<{ ok: boolean; data?: unknown }> {
    const tool = Object.hasOwn(this.#tools, name) ? this.#tools[name] : undefined;
    if (!tool) return { ok: false };
    try {
      return { ok: true, data: (await tool(args)) ?? null };
    } catch {
      // The agent goes on without it; the page has its own way to report its errors
      return { ok: false };
    }
  }

  #keep({ state, conversation }: Schemas['ConversationState']): void {
    this.#state = state;
    this.#conversation = conversation;
  }
}
