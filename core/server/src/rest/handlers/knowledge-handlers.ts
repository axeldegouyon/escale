import type { KnowledgeService } from '../../app/knowledge/knowledge-service.ts';
import { auditActor } from '../../app/tools/audit-service.ts';
import type { AuditActor } from '../../app/tools/audit-service.ts';
import type { ID } from '../../domain/ids.ts';
import { requester, staffOf } from '../access.ts';
import type { ApiRequest, HandlersOf } from '../types.ts';
import { documentView, suggestionView } from '../views.ts';

/** The knowledge base, its suggestions and its semantic index. */
export function knowledgeHandlers(
  knowledge: KnowledgeService,
): HandlersOf<
  | 'listCollections'
  | 'createCollection'
  | 'updateCollection'
  | 'deleteCollection'
  | 'listDocuments'
  | 'saveDocuments'
  | 'getDocument'
  | 'updateDocument'
  | 'deleteDocument'
  | 'searchKnowledge'
  | 'listSuggestions'
  | 'acceptSuggestion'
  | 'dropSuggestion'
  | 'listGaps'
  | 'dropGap'
  | 'getIndexStatus'
  | 'rebuildIndex'
> {
  const reviewer = (request: Pick<ApiRequest, 'principal'>): AuditActor & { id: ID } => {
    const staff = staffOf(request);
    return { ...auditActor(staff), id: staff.id };
  };
  const indexView = <T extends { id: ID; model: string; dimensions: number; createdAt: Date }>(
    index: (T & { total: number; done: number }) | null,
  ) => {
    if (!index) return null;
    const { id, model, dimensions, total, done, createdAt } = index;
    return { id, model, dimensions, total, done, createdAt };
  };
  return {
    async listCollections() {
      return { items: await knowledge.collections() };
    },
    createCollection: (request) =>
      knowledge.createCollection(auditActor(requester(request)), request.body),
    updateCollection: (request) =>
      knowledge.updateCollection(auditActor(requester(request)), request.path.id, request.body),
    deleteCollection: (request) =>
      knowledge.deleteCollection(auditActor(requester(request)), request.path.id),
    async listDocuments({ query: { limit = 50, cursor, q, ...filter } }) {
      const page = await knowledge.documents({ ...filter, query: q }, { limit, cursor });
      return { items: page.items.map(documentView), nextCursor: page.nextCursor };
    },
    async saveDocuments(request) {
      const actor = auditActor(requester(request));
      const documents = await knowledge.import(actor, request.body.documents);
      return { items: documents.map(documentView) };
    },
    async getDocument({ path }) {
      return documentView(await knowledge.document(path.id));
    },
    async updateDocument(request) {
      const { path, body } = request;
      const actor = auditActor(requester(request));
      return documentView(await knowledge.updateDocument(actor, path.id, body));
    },
    deleteDocument: (request) =>
      knowledge.deleteDocument(auditActor(requester(request)), request.path.id),
    searchKnowledge({ body }) {
      const { query, language, collectionIds = [] } = body;
      const options = { principalKind: 'staff', recordGap: false };
      return knowledge.search(query, language, collectionIds, options);
    },
    async listSuggestions({ query: { status, limit = 50, cursor } }) {
      const page = await knowledge.suggestions(status, { limit, cursor });
      return { items: page.items.map(suggestionView), nextCursor: page.nextCursor };
    },
    async acceptSuggestion(request) {
      const { path, body } = request;
      return documentView(await knowledge.acceptSuggestion(reviewer(request), path.id, body));
    },
    dropSuggestion: (request) => knowledge.dropSuggestion(reviewer(request), request.path.id),
    async listGaps() {
      return { items: await knowledge.gaps() };
    },
    dropGap: ({ path }) => knowledge.dropGap(path.id),
    async getIndexStatus() {
      const { active, building, outdated } = await knowledge.indexStatus();
      return { active: indexView(active), building: indexView(building), outdated };
    },
    rebuildIndex: (request) => knowledge.startReindex(auditActor(requester(request))),
  };
}
