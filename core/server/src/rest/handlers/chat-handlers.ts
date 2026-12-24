import type { ActionDecisionService } from '../../app/agents/action-decision-service.ts';
import type { ConversationService } from '../../app/agents/conversation-service.ts';
import type { ActionService } from '../../app/tools/action-service.ts';
import { customerOf, requester, staffOf } from '../access.ts';
import type { HandlersOf } from '../types.ts';

interface Dependencies {
  conversations: ConversationService;
  actions: ActionService;
  decisions: ActionDecisionService;
}

/** Conversations with an agent, and the actions it proposes. */
export function chatHandlers({
  conversations,
  actions,
  decisions,
}: Dependencies): HandlersOf<
  | 'startConversation'
  | 'sendMessage'
  | 'sendToolResult'
  | 'answerResolution'
  | 'requestHandover'
  | 'rateAnswer'
  | 'listActions'
  | 'getAction'
  | 'confirmAction'
  | 'cancelAction'
  | 'approveAction'
  | 'rejectAction'
> {
  return {
    startConversation(request) {
      const { language, ticketId, preview } = request.body;
      return conversations.start(requester(request), {
        language,
        ticketId,
        preview: preview && {
          profileVersionId: preview.agentVersionId,
          customerId: preview.customerId,
        },
      });
    },
    async sendMessage(request) {
      const { state, text, attachmentIds = [] } = request.body;
      return conversations.send(requester(request), state, text, attachmentIds, request.signal);
    },
    async sendToolResult(request) {
      const { state, callId, ...result } = request.body;
      const principal = requester(request);
      return conversations.clientToolResult(principal, state, callId, result, request.signal);
    },
    answerResolution(request) {
      const { state, solved } = request.body;
      return conversations.resolve(requester(request), state, solved);
    },
    requestHandover(request) {
      const { state, reason } = request.body;
      return conversations.handOver(customerOf(request), state, reason);
    },
    rateAnswer(request) {
      const { state, messageId, ...rating } = request.body;
      return conversations.rate(customerOf(request), state, messageId, rating);
    },
    async listActions(request) {
      const { status, limit = 50, cursor } = request.query;
      const { language } = staffOf(request);
      const page = await actions.list(status ? { status } : {}, { limit, cursor });
      const items = await Promise.all(page.items.map((item) => decisions.card(item, language)));
      return { items, nextCursor: page.nextCursor };
    },
    getAction: (request) => decisions.get(requester(request), request.path.id),
    async confirmAction(request) {
      const { path, body, signal } = request;
      return conversations.decide(requester(request), path.id, 'confirm', body.state, signal);
    },
    async cancelAction(request) {
      const { path, body, signal } = request;
      return conversations.decide(requester(request), path.id, 'cancel', body.state, signal);
    },
    async approveAction(request) {
      return (await decisions.approve(staffOf(request), request.path.id)).card;
    },
    async rejectAction(request) {
      const { path, body } = request;
      return (await decisions.reject(staffOf(request), path.id, body.reason)).card;
    },
  };
}
