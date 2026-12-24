import type { ID } from './ids.ts';
import type { ActionCard } from './pending-action.ts';
import type { AnswerSource } from './ticket.ts';

/** What a client receives while an agent works, in the order it happens. */
export type AgentEvent =
  /** The next sentences of the answer being written. */
  | { type: 'text'; messageId: ID; text: string }
  | {
      type: 'tool_progress';
      callId: string;
      tool: string;
      title: string;
      status: 'started' | 'done' | 'failed';
    }
  | { type: 'action'; action: ActionCard }
  /** The agent asks whether the problem is solved. */
  | { type: 'resolution' }
  | {
      type: 'handover';
      ticketId: ID | null;
      ticketLabel: string | null;
      /** True for a visitor, who has no ticket and leaves a message instead. */
      contact: boolean;
    }
  | { type: 'client_tool'; callId: string; name: string; args: Record<string, unknown> }
  /** A complete answer. The mark tells machines that an AI wrote it. */
  | { type: 'message'; messageId: ID; text: string; aiGenerated: true; sources: AnswerSource[] }
  | { type: 'error'; code: string; message: string };
