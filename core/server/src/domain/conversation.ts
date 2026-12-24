import type { ID } from './ids.ts';
import type { Json } from './json.ts';
import type { Language } from './language.ts';
import type { AnswerSource } from './ticket.ts';

export type ConversationStatus = 'active' | 'asking_resolution' | 'closed';
export type Resolution = 'confirmed' | 'handed_over' | 'unconfirmed';

export interface ToolCallRequest {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** A message of the conversation, as the runtime needs it to go on. */
export type ConversationMessage =
  | { role: 'user'; id: ID; text: string; at: number; files?: { id: ID; name: string }[] }
  | {
      role: 'assistant';
      id: ID;
      text: string;
      at: number;
      runId: ID;
      toolCalls: ToolCallRequest[];
      sources?: AnswerSource[];
    }
  | { role: 'tool'; callId: string; name: string; content: string; ok: boolean }
  /** Something Escale tells the model, such as the outcome of a confirmed action. */
  | { role: 'notice'; text: string };

export type AgentRunStatus = 'running' | 'awaiting_confirmation' | 'done' | 'failed';

/** Figures of one agent turn, without any content. */
export interface AgentRunSummary {
  id: ID;
  profileVersionId: ID;
  model: string | null;
  status: AgentRunStatus;
  steps: number;
  tainted: boolean;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  errorCode: string | null;
  startedAt: number;
  finishedAt: number | null;
}

/** The latest result of each tool, which procedure rules can read. */
export type ToolResults = Record<string, Json>;

/**
 * A chat between a principal and the agent of their audience.
 * It is sealed by the server and held by the client: nothing of it is stored here.
 */
export interface Conversation {
  id: ID;
  profileVersionId: ID;
  language: Language;
  status: ConversationStatus;
  resolution: Resolution | null;
  messages: ConversationMessage[];
  results: ToolResults;
  runs: AgentRunSummary[];
  /** Name of the active procedure and index of its current step. */
  procedure: { name: string; step: number } | null;
  topicId: ID | null;
  topicCounted: boolean;
  ticketId: ID | null;
  /** True once untrusted content was read: writes then always need a confirmation. */
  tainted: boolean;
  /** Actions shown to the requester, by ID, with the tool call each one answers. */
  actions: Record<ID, { callId: string; toolName: string }>;
  /** Client-side tool calls the host page has to answer. */
  clientCalls: string[];
  progress: { repeatedCalls: Record<string, number>; questions: number; negative: number };
  /** Last message stored on the ticket: only the later ones still have to be. */
  savedUpTo: ID | null;
  /** Set when an administrator tries a draft: nothing then changes any data. */
  preview: { audience: 'visitor' | 'customer' | 'admin'; customerId: ID | null } | null;
  expiresAt: number;
}

/** Hours a sealed conversation stays valid after its last message. */
export const CONVERSATION_TTL_HOURS = 24;

/** Oldest tool results are cut to this size once the conversation grows long. */
const OLD_RESULT_CHARS = 1_000;
const RECENT_MESSAGES = 30;

/**
 * Keeps a long conversation within the size a client can send back.
 * @param maxMessages number of messages kept; the oldest ones go first.
 */
export function compact(conversation: Conversation, maxMessages: number): void {
  const { messages } = conversation;
  for (const message of messages.slice(0, -RECENT_MESSAGES)) {
    if (message.role === 'tool' && message.content.length > OLD_RESULT_CHARS) {
      message.content = `${message.content.slice(0, OLD_RESULT_CHARS)}…`;
    }
  }
  if (messages.length > maxMessages) {
    // Cut before a user message, so a tool result never loses the call it answers
    let start = messages.length - maxMessages;
    while (start < messages.length && messages[start]?.role !== 'user') start += 1;
    conversation.messages = messages.slice(start);
  }
}

/** Starts an empty conversation with a version of the agent's profile. */
export function newConversation(
  id: ID,
  profileVersionId: ID,
  language: Language,
  now: Date,
  preview: Conversation['preview'] = null,
): Conversation {
  return {
    id,
    profileVersionId,
    language,
    status: 'active',
    resolution: null,
    messages: [],
    results: {},
    runs: [],
    procedure: null,
    topicId: null,
    topicCounted: false,
    ticketId: null,
    tainted: false,
    actions: {},
    clientCalls: [],
    progress: { repeatedCalls: {}, questions: 0, negative: 0 },
    savedUpTo: null,
    preview,
    expiresAt: now.getTime() + CONVERSATION_TTL_HOURS * 3_600_000,
  };
}

/** Lists the tool calls that still have no result. */
export function openCalls(conversation: Conversation): ToolCallRequest[] {
  const answered = new Set(
    conversation.messages.flatMap((message) => (message.role === 'tool' ? [message.callId] : [])),
  );
  return conversation.messages.flatMap((message) =>
    message.role === 'assistant' ? message.toolCalls.filter((call) => !answered.has(call.id)) : [],
  );
}

/**
 * Gives a tool call its result. When the conversation went on without waiting for it,
 * the result comes as a notice instead, since a call has only one answer.
 */
export function settleCall(
  conversation: Conversation,
  callId: string,
  content: string,
  ok: boolean,
): void {
  const call = openCalls(conversation).find((item) => item.id === callId);
  if (!call) {
    conversation.messages.push({ role: 'notice', text: content });
    return;
  }
  const index = conversation.messages.findIndex(
    (message) => message.role === 'assistant' && message.toolCalls.some(({ id }) => id === callId),
  );
  let end = index + 1;
  while (conversation.messages[end]?.role === 'tool') end += 1;
  conversation.messages.splice(end, 0, { role: 'tool', callId, name: call.name, content, ok });
}

/** Tells whether the conversation holds an answer of the agent with this ID. */
export function hasAnswer(conversation: Conversation, messageId: ID): boolean {
  return conversation.messages.some(
    (message) => message.role === 'assistant' && message.id === messageId,
  );
}
