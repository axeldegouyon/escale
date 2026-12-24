import { conflict, invalid, notFound } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type { Job } from '../../domain/job.ts';
import {
  splitIntoChunks,
  type DocumentStatus,
  type KnowledgeCollection,
  type KnowledgeDocument,
  type KnowledgeSuggestion,
  type Passage,
} from '../../domain/knowledge.ts';
import type { Language } from '../../domain/language.ts';
import type { Page, PageRequest } from '../../domain/page.ts';
import type {
  DocumentFilter,
  EmbeddingIndex,
  KnowledgeGap,
  KnowledgeRepository,
  SearchIndex,
} from '../../domain/ports/knowledge.ts';
import type { Clock, JobQueue, Logger, UnitOfWork } from '../../domain/ports/platform.ts';
import { removePersonalDetails } from '../../domain/redaction.ts';
import type { SettingsReader } from '../admin/settings-reader.ts';
import type { JobHandler } from '../jobs/job-runner.ts';
import type { ModelRouter } from '../llm/model-router.ts';
import type { AuditActor, AuditService } from '../tools/audit-service.ts';
import { htmlToMarkdown } from './html-to-markdown.ts';

const EMBED_BATCH = 64;
const MAX_IMPORT = 100;

export interface DocumentInput {
  collectionId: ID;
  externalRef?: string | null | undefined;
  language: Language;
  title: string;
  body: string;
  format?: 'markdown' | 'text' | 'html' | undefined;
  sourceUrl?: string | null | undefined;
  tags?: string[] | undefined;
  status?: DocumentStatus | undefined;
}

export interface SearchResult {
  passages: Passage[];
  /** True when nothing answers the question well. */
  isGap: boolean;
}

export interface KnowledgeOptions {
  /** Similarity a passage needs to count as an answer. Below it, the question is kept as a gap. */
  goodSimilarity: number;
}

interface Dependencies {
  knowledge: KnowledgeRepository;
  index: SearchIndex;
  models: ModelRouter;
  settings: SettingsReader;
  jobs: JobQueue;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
  logger: Logger;
}

/** Keeps the general knowledge of the installation and finds the passages that answer a question. */
export class KnowledgeService implements JobHandler {
  readonly #deps: Dependencies;
  readonly #options: KnowledgeOptions;

  constructor(dependencies: Dependencies, options: KnowledgeOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  collections(): Promise<(KnowledgeCollection & { documentCount: number })[]> {
    return this.#deps.knowledge.collections();
  }

  async createCollection(
    actor: AuditActor,
    input: { name: string; description?: string | null | undefined },
  ): Promise<KnowledgeCollection> {
    const { knowledge, clock, audit } = this.#deps;
    await this.#assertNameFree(input.name);
    const now = clock.now();
    const collection = {
      id: newId(),
      name: input.name,
      description: input.description ?? null,
      createdAt: now,
      updatedAt: now,
    };
    await knowledge.insertCollection(collection);
    const target = { kind: 'collection', id: collection.id };
    await audit.record(actor, 'collection.created', target, { name: input.name });
    return collection;
  }

  async updateCollection(
    actor: AuditActor,
    id: ID,
    changes: { name?: string; description?: string | null },
  ): Promise<KnowledgeCollection> {
    const { knowledge, clock, audit } = this.#deps;
    const collection = await this.#collection(id);
    if (changes.name && changes.name !== collection.name) await this.#assertNameFree(changes.name);
    await knowledge.updateCollection(id, changes, clock.now());
    await audit.record(actor, 'collection.updated', { kind: 'collection', id });
    return this.#collection(id);
  }

  /** Deletes a collection with its documents. */
  async deleteCollection(actor: AuditActor, id: ID): Promise<void> {
    const { name } = await this.#collection(id);
    await this.#deps.knowledge.deleteCollection(id);
    await this.#deps.audit.record(
      actor,
      'collection.deleted',
      { kind: 'collection', id },
      { name },
    );
  }

  documents(filter: DocumentFilter, page: PageRequest): Promise<Page<KnowledgeDocument>> {
    return this.#deps.knowledge.documents(filter, page);
  }

  async document(id: ID): Promise<KnowledgeDocument> {
    const document = await this.#deps.knowledge.findDocument(id);
    if (!document) throw notFound('Document');
    return document;
  }

  /**
   * Saves documents. One with a known external reference replaces the one of its language.
   * @throws DomainError when a collection does not exist or the list is too long.
   */
  async import(actor: AuditActor, inputs: DocumentInput[]): Promise<KnowledgeDocument[]> {
    if (inputs.length > MAX_IMPORT) {
      throw invalid('documents', `At most ${MAX_IMPORT} documents at a time`);
    }
    return this.#deps.tx.withinTx(async () => {
      const saved: KnowledgeDocument[] = [];
      for (const input of inputs) saved.push(await this.#save(actor, null, input));
      return saved;
    });
  }

  /** Changes a document. Its passages are searchable at once, by words, then by meaning. */
  async updateDocument(
    actor: AuditActor,
    id: ID,
    changes: Partial<DocumentInput>,
  ): Promise<KnowledgeDocument> {
    const document = await this.document(id);
    return this.#deps.tx.withinTx(() =>
      this.#save(actor, document, {
        collectionId: document.collectionId,
        language: document.language,
        title: document.title,
        body: document.bodyMarkdown,
        ...withoutUndefined(changes),
      }),
    );
  }

  async deleteDocument(actor: AuditActor, id: ID): Promise<void> {
    const { title } = await this.document(id);
    await this.#deps.knowledge.deleteDocument(id);
    await this.#deps.audit.record(actor, 'document.deleted', { kind: 'document', id }, { title });
  }

  /**
   * Finds the passages that answer a question, in its language, then in the default language.
   * When the embedding provider does not answer, the search goes on with words alone.
   */
  async search(
    query: string,
    language: Language,
    collectionIds: ID[],
    options: { limit?: number; principalKind: string; recordGap?: boolean },
  ): Promise<SearchResult> {
    const { index, settings } = this.#deps;
    const semantic = await this.#embedQuery(query, options.principalKind);
    const { limit = 5 } = options;
    const request = { query, collectionIds, semantic, limit };
    let passages = await index.search({ ...request, language });
    const { defaultLanguage } = await settings.current();
    if (passages.length === 0 && language !== defaultLanguage) {
      passages = await index.search({ ...request, language: defaultLanguage });
    }
    const best = passages.length > 0 ? Math.max(...passages.map((item) => item.score)) : null;
    const isGap = best === null || (semantic !== null && best < this.#options.goodSimilarity);
    if (isGap && options.recordGap) await this.#recordGap(query, language, best, semantic);
    return { passages, isGap };
  }

  gaps(limit = 50): Promise<KnowledgeGap[]> {
    return this.#deps.knowledge.gaps(limit);
  }

  /** Drops a question, with the ones that say the same. */
  dropGap(id: ID): Promise<void> {
    return this.#deps.knowledge.deleteGap(id);
  }

  suggestions(
    status: KnowledgeSuggestion['status'] | undefined,
    page: PageRequest,
  ): Promise<Page<KnowledgeSuggestion>> {
    return this.#deps.knowledge.suggestions(status, page);
  }

  /** Publishes a suggestion as a person edited it. */
  async acceptSuggestion(
    actor: AuditActor & { id: ID },
    id: ID,
    edited: { title?: string; body?: string; collectionId?: ID; status?: DocumentStatus },
  ): Promise<KnowledgeDocument> {
    const { knowledge, tx } = this.#deps;
    const suggestion = await this.#pendingSuggestion(id);
    return tx.withinTx(async () => {
      const document = await this.#save(actor, null, {
        collectionId: edited.collectionId ?? suggestion.collectionId,
        language: suggestion.language,
        title: edited.title ?? suggestion.title,
        body: edited.body ?? suggestion.bodyMarkdown,
        status: edited.status ?? 'published',
      });
      await knowledge.reviewSuggestion(id, {
        status: 'accepted',
        reviewedBy: actor.id,
        documentId: document.id,
      });
      if (suggestion.sourceGapId) {
        await knowledge.resolveGap(suggestion.sourceGapId, document.id);
      }
      return document;
    });
  }

  async dropSuggestion(actor: AuditActor & { id: ID }, id: ID): Promise<void> {
    await this.#pendingSuggestion(id);
    await this.#deps.knowledge.reviewSuggestion(id, {
      status: 'dropped',
      reviewedBy: actor.id,
      documentId: null,
    });
    await this.#deps.audit.record(actor, 'suggestion.dropped', { kind: 'suggestion', id });
  }

  /** Describes the vectors in use and the ones being built. */
  async indexStatus(): Promise<{
    active: (EmbeddingIndex & { total: number; done: number }) | null;
    building: (EmbeddingIndex & { total: number; done: number }) | null;
    /** True when the model of the settings is not the one in use. */
    outdated: boolean;
  }> {
    const { index, models } = this.#deps;
    const indexes = await index.indexes();
    const describe = async (
      status: EmbeddingIndex['status'],
    ): Promise<(EmbeddingIndex & { total: number; done: number }) | null> => {
      const found = indexes.find((item) => item.status === status);
      return found ? { ...found, ...(await index.progress(found.id)) } : null;
    };
    const [active, building] = [await describe('active'), await describe('building')];
    const task = await models.taskModel('embedding');
    const outdated =
      task !== null && (active?.model !== task.model || active.providerId !== task.providerId);
    return { active, building, outdated };
  }

  /**
   * Builds the vectors again with the current embedding model, in the background.
   * The search keeps working on the old ones until they are all ready.
   */
  async startReindex(actor: AuditActor): Promise<void> {
    const { index, models, jobs, audit, tx, clock } = this.#deps;
    const task = await models.taskModel('embedding');
    if (!task) throw conflict('Choose an embedding model first');
    const provider = await models.embedder(task.providerId, task.model);
    const { vectors } = await provider.embed(['dimensions'], { principalKind: 'system' });
    const id = newId();
    await tx.withinTx(async () => {
      for (const { id: old, status } of await index.indexes()) {
        if (status === 'building') await index.deleteIndex(old);
      }
      await index.createIndex({
        id,
        providerId: task.providerId,
        model: task.model,
        dimensions: vectors[0]?.length ?? 0,
        status: 'building',
        createdAt: clock.now(),
        activatedAt: null,
      });
      await jobs.enqueue({ kind: 'knowledge.reindex', payload: { indexId: id } });
      await audit.record(actor, 'knowledge.reindexed', null, { model: task.model });
    });
  }

  /** Computes the missing vectors of one document, or of a whole index. */
  async handle(job: Job): Promise<void> {
    const { index, jobs, clock } = this.#deps;
    const indexes = await index.indexes();
    if (job.kind === 'knowledge.embed') {
      const documentId = job.payload['documentId'] as ID;
      for (const target of indexes) {
        while (await this.#embedBatch(target, documentId));
      }
      return;
    }
    const target = indexes.find((item) => item.id === job.payload['indexId']);
    if (target?.status !== 'building') return;
    if (await this.#embedBatch(target, null)) {
      // One batch per job: a restart loses nothing and other jobs are not held up
      await jobs.enqueue({ kind: 'knowledge.reindex', payload: job.payload });
    } else {
      await index.activate(target.id, clock.now());
    }
  }

  /** @returns false when nothing was missing. */
  async #embedBatch(target: EmbeddingIndex, documentId: ID | null): Promise<boolean> {
    const { index, models } = this.#deps;
    const missing = await index.missing(target.id, documentId, EMBED_BATCH);
    if (missing.length === 0 || !target.providerId) return false;
    const provider = await models.embedder(target.providerId, target.model);
    const texts = missing.map((chunk) => chunk.text);
    const { vectors } = await provider.embed(texts, { principalKind: 'system' });
    if (vectors.length !== missing.length || vectors.some((v) => v.length !== target.dimensions)) {
      throw new Error('The embedding model gave vectors of an unexpected size');
    }
    await index.saveVectors(
      target.id,
      missing.map((chunk, position) => ({ chunkId: chunk.id, vector: vectors[position]! })),
    );
    return true;
  }

  async #embedQuery(
    query: string,
    principalKind: string,
  ): Promise<{ indexId: ID; vector: number[] } | null> {
    const { index, models, logger } = this.#deps;
    const active = (await index.indexes()).find((item) => item.status === 'active');
    if (!active?.providerId) return null;
    try {
      const provider = await models.embedder(active.providerId, active.model);
      const { vectors } = await provider.embed([query], { principalKind });
      const [vector] = vectors;
      return vector?.length === active.dimensions ? { indexId: active.id, vector } : null;
    } catch (error) {
      logger.warn('query not embedded, words only', { reason: (error as Error).message });
      return null;
    }
  }

  async #recordGap(
    query: string,
    language: Language,
    bestScore: number | null,
    semantic: { indexId: ID; vector: number[] } | null,
  ): Promise<void> {
    const text = removePersonalDetails(query).slice(0, 500);
    await this.#deps.knowledge.insertGap({
      id: newId(),
      language,
      query: text,
      bestScore,
      index: semantic ? { id: semantic.indexId, vector: semantic.vector } : null,
      createdAt: this.#deps.clock.now(),
    });
  }

  /** Saves one document and its passages. Must run in a transaction. */
  async #save(
    actor: AuditActor,
    existing: KnowledgeDocument | null,
    input: DocumentInput,
  ): Promise<KnowledgeDocument> {
    const { knowledge, index, jobs, audit, settings, clock } = this.#deps;
    await this.#collection(input.collectionId);
    const { languages } = await settings.current();
    if (!languages.includes(input.language)) {
      throw invalid('language', `The language must be one of: ${languages.join(', ')}`);
    }
    const sameReference = input.externalRef
      ? await knowledge.findByReference(input.externalRef, input.language)
      : null;
    if (existing && sameReference && sameReference.id !== existing.id) {
      throw conflict('Another document has this reference in this language');
    }
    const previous = existing ?? sameReference;
    const now = clock.now();
    const status = input.status ?? previous?.status ?? 'published';
    const body = input.format === 'html' ? htmlToMarkdown(input.body) : input.body;
    if (body.trim() === '') throw invalid('body', 'The document is empty');
    const document: KnowledgeDocument = {
      id: previous?.id ?? newId(),
      collectionId: input.collectionId,
      externalRef:
        input.externalRef === undefined ? (previous?.externalRef ?? null) : input.externalRef,
      language: input.language,
      title: input.title,
      bodyMarkdown: body,
      sourceUrl: input.sourceUrl === undefined ? (previous?.sourceUrl ?? null) : input.sourceUrl,
      status,
      tags: input.tags ?? previous?.tags ?? [],
      publishedAt: status === 'published' ? (previous?.publishedAt ?? now) : null,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    await knowledge.saveDocument(document, actor.kind === 'staff' ? actor.id : null);
    await index.replaceChunks(document.id, document.language, splitIntoChunks(body), now);
    await jobs.enqueue({
      kind: 'knowledge.embed',
      payload: { documentId: document.id },
      dedupeKey: `embed:${document.id}`,
    });
    await audit.record(
      actor,
      previous ? 'document.updated' : 'document.created',
      { kind: 'document', id: document.id },
      { title: document.title, status },
    );
    return document;
  }

  async #collection(id: ID): Promise<KnowledgeCollection> {
    const collection = await this.#deps.knowledge.findCollection(id);
    if (!collection) throw notFound('Collection');
    return collection;
  }

  async #assertNameFree(name: string): Promise<void> {
    const taken = (await this.collections()).some((collection) => collection.name === name);
    if (taken) throw conflict('Another collection has this name');
  }

  async #pendingSuggestion(id: ID): Promise<KnowledgeSuggestion> {
    const suggestion = await this.#deps.knowledge.findSuggestion(id);
    if (!suggestion) throw notFound('Suggestion');
    if (suggestion.status !== 'pending') throw conflict('This suggestion was already reviewed');
    return suggestion;
  }
}

/** Removes the fields a partial update leaves out. */
function withoutUndefined<T extends object>(
  value: T,
): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}
