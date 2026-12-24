import type { ID } from '../ids.ts';
import type {
  Chunk,
  DocumentStatus,
  KnowledgeCollection,
  KnowledgeDocument,
  KnowledgeSuggestion,
  Passage,
} from '../knowledge.ts';
import type { Language } from '../language.ts';
import type { Page, PageRequest } from '../page.ts';

export interface DocumentFilter {
  collectionId?: ID | undefined;
  language?: Language | undefined;
  status?: DocumentStatus | undefined;
  query?: string | undefined;
}

export interface KnowledgeRepository {
  collections(): Promise<(KnowledgeCollection & { documentCount: number })[]>;
  findCollection(id: ID): Promise<KnowledgeCollection | null>;
  insertCollection(collection: KnowledgeCollection): Promise<void>;
  updateCollection(
    id: ID,
    changes: { name?: string; description?: string | null },
    now: Date,
  ): Promise<void>;
  deleteCollection(id: ID): Promise<void>;
  documents(filter: DocumentFilter, page: PageRequest): Promise<Page<KnowledgeDocument>>;
  findDocument(id: ID): Promise<KnowledgeDocument | null>;
  findByReference(externalRef: string, language: Language): Promise<KnowledgeDocument | null>;
  saveDocument(document: KnowledgeDocument, staffId: ID | null): Promise<void>;
  deleteDocument(id: ID): Promise<void>;
  insertGap(gap: {
    id: ID;
    language: Language;
    query: string;
    bestScore: number | null;
    index: { id: ID; vector: number[] } | null;
    createdAt: Date;
  }): Promise<void>;
  /** Unanswered questions, those asked the most first. */
  gaps(limit: number): Promise<KnowledgeGap[]>;
  resolveGap(id: ID, documentId: ID): Promise<void>;
  deleteGap(id: ID): Promise<void>;
  suggestions(
    status: KnowledgeSuggestion['status'] | undefined,
    page: PageRequest,
  ): Promise<Page<KnowledgeSuggestion>>;
  findSuggestion(id: ID): Promise<KnowledgeSuggestion | null>;
  insertSuggestion(suggestion: KnowledgeSuggestion): Promise<void>;
  reviewSuggestion(
    id: ID,
    review: { status: 'accepted' | 'dropped'; reviewedBy: ID; documentId: ID | null },
  ): Promise<void>;
  hasSuggestionFor(source: { ticketId: ID } | { gapId: ID }): Promise<boolean>;
}

/** A question the knowledge base did not answer, without any link to who asked it. */
export interface KnowledgeGap {
  id: ID;
  language: Language;
  query: string;
  count: number;
  bestScore: number | null;
  lastSeenAt: Date;
}

export interface EmbeddingIndex {
  id: ID;
  providerId: ID | null;
  model: string;
  dimensions: number;
  status: 'building' | 'active' | 'retired';
  createdAt: Date;
  activatedAt: Date | null;
}

export interface SearchRequest {
  query: string;
  language: Language;
  collectionIds: ID[];
  /** Vector of the query, with the index it can be compared in. */
  semantic: { indexId: ID; vector: number[] } | null;
  limit: number;
}

/** Full-text and vector search over the passages of the documents. */
export interface SearchIndex {
  replaceChunks(documentId: ID, language: Language, chunks: Chunk[], now: Date): Promise<void>;
  search(request: SearchRequest): Promise<Passage[]>;
  indexes(): Promise<EmbeddingIndex[]>;
  createIndex(index: EmbeddingIndex): Promise<void>;
  /** Makes an index the one in use and deletes the others. */
  activate(id: ID, now: Date): Promise<void>;
  deleteIndex(id: ID): Promise<void>;
  /** Passages without a vector in an index, of one document or of all. */
  missing(indexId: ID, documentId: ID | null, limit: number): Promise<{ id: ID; text: string }[]>;
  progress(indexId: ID): Promise<{ total: number; done: number }>;
  saveVectors(indexId: ID, vectors: { chunkId: ID; vector: number[] }[]): Promise<void>;
}
