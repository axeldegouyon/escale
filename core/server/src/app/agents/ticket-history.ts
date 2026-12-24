import type { Conversation } from '../../domain/conversation.ts';
import type { TicketMessage } from '../../domain/ticket.ts';

/** Puts the public history of a ticket into a conversation, for the agent to go on from there. */
export function loadHistory(
  conversation: Conversation,
  ticket: { id: string; label: string; status: string; messages: TicketMessage[] },
): void {
  conversation.ticketId = ticket.id;
  // What was written on the ticket, by the staff included, is data for the agent
  conversation.tainted = true;
  conversation.messages.push({
    role: 'notice',
    text: `The customer goes on with their request ${ticket.label} (${ticket.status}).`,
  });
  for (const message of ticket.messages) {
    const at = message.createdAt.getTime();
    const { id, body } = message;
    if (message.authorKind === 'customer') {
      conversation.messages.push({ role: 'user', id, text: body, at });
    } else if (message.authorKind === 'ai_agent') {
      const runId = message.runId ?? id;
      conversation.messages.push({ role: 'assistant', id, text: body, at, runId, toolCalls: [] });
    } else {
      const text = `The support team wrote: ${JSON.stringify(body)}`;
      conversation.messages.push({ role: 'notice', text });
    }
  }
}
