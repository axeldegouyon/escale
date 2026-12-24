import { sql } from 'kysely';
import type { ID } from '../../domain/ids.ts';
import type {
  KnowledgeCollection,
  KnowledgeDocument,
  KnowledgeSuggestion,
} from '../../domain/knowledge.ts';
import type { Language } from '../../domain/language.ts';
import { decodeCursor, toPage, type Page, type PageRequest } from '../../domain/page.ts';
import type {
  DocumentFilter,
  KnowledgeGap,
  KnowledgeRepository,
} from '../../domain/ports/knowledge.ts';
import type { Database } from './database.ts';
import { likePattern } from './like.ts';
import { vectorLiteral } from './search-index.ts';

/** Similarity above which two questions count as the same gap. */
const SAME_QUESTION = 0.85;

const DOCUMENT_COLUMNS = [
  'id',
  'collectionId',
  'externalRef',
  'language',
  'title',
  'bodyMarkdown',
  'sourceUrl',
  'status',
  'tags',
  'publishedAt',
  'createdAt',
  'updatedAt',
] as const;

export class PgKnowledgeRepository implements KnowledgeRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  collections(): Promise<(KnowledgeCollection & { documentCount: number })[]> {
    return this.#database.db
      .selectFrom('knowledgeCollections')
      .selectAll()
      .select((eb) =>
        eb
          .selectFrom('knowledgeDocuments')
          .select((inner) => inner.fn.countAll<number>().as('count'))
          .whereRef('collectionId', '=', 'knowledgeCollections.id')
          .as('documentCount'),
      )
      .orderBy('name')
      .$castTo<KnowledgeCollection & { documentCount: number }>()
      .execute();
  }

  async findCollection(id: ID): Promise<KnowledgeCollection | null> {
    const row = await this.#database.db
      .selectFrom('knowledgeCollections')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async insertCollection(collection: KnowledgeCollection): Promise<void> {
    await this.#database.db.insertInto('knowledgeCollections').values(collection).execute();
  }

  async updateCollection(
    id: ID,
    changes: { name?: string; description?: string | null },
    now: Date,
  ): Promise<void> {
    await this.#database.db
      .updateTable('knowledgeCollections')
      .set({ ...changes, updatedAt: now })
      .where('id', '=', id)
      .execute();
  }

  async deleteCollection(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('knowledgeCollections').where('id', '=', id).execute();
  }

  async documents(filter: DocumentFilter, page: PageRequest): Promise<Page<KnowledgeDocument>> {
    let select = this.#database.db.selectFrom('knowledgeDocuments').select(DOCUMENT_COLUMNS);
    if (filter.collectionId) select = select.where('collectionId', '=', filter.collectionId);
    if (filter.language) select = select.where('language', '=', filter.language);
    if (filter.status) select = select.where('status', '=', filter.status);
    if (filter.query) select = select.where('title', 'ilike', likePattern(filter.query));
    if (page.cursor) select = select.where('id', '<', decodeCursor(page.cursor, 1)[0]!);
    const rows = await select
      .orderBy('id', 'desc')
      .limit(page.limit + 1)
      .execute();
    return toPage(rows, page.limit, (row) => [row.id]);
  }

  async findDocument(id: ID): Promise<KnowledgeDocument | null> {
    const row = await this.#database.db
      .selectFrom('knowledgeDocuments')
      .select(DOCUMENT_COLUMNS)
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async findByReference(
    externalRef: string,
    language: Language,
  ): Promise<KnowledgeDocument | null> {
    const row = await this.#database.db
      .selectFrom('knowledgeDocuments')
      .select(DOCUMENT_COLUMNS)
      .where('externalRef', '=', externalRef)
      .where('language', '=', language)
      .executeTakeFirst();
    return row ?? null;
  }

  async saveDocument(document: KnowledgeDocument, staffId: ID | null): Promise<void> {
    const { id: _id, createdAt: _createdAt, ...values } = document;
    await this.#database.db
      .insertInto('knowledgeDocuments')
      .values({ ...document, createdBy: staffId, updatedBy: staffId })
      .onConflict((conflict) =>
        conflict.column('id').doUpdateSet({ ...values, updatedBy: staffId }),
      )
      .execute();
  }

  async deleteDocument(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('knowledgeDocuments').where('id', '=', id).execute();
  }

  async insertGap(gap: {
    id: ID;
    language: Language;
    query: string;
    bestScore: number | null;
    index: { id: ID; vector: number[] } | null;
    createdAt: Date;
  }): Promise<void> {
    const { index, ...values } = gap;
    await this.#database.db
      .insertInto('knowledgeGaps')
      .values({
        ...values,
        indexId: index?.id ?? null,
        embedding: index ? sql<never>`${vectorLiteral(index.vector)}::vector` : null,
      })
      .execute();
  }

  async gaps(limit: number): Promise<KnowledgeGap[]> {
    // Each question counts the ones that say the same; only the newest of a group is listed
    const { rows } = await sql<KnowledgeGap>`
      WITH recent AS (
        SELECT * FROM knowledge_gaps WHERE resolved_by_document_id IS NULL
        ORDER BY created_at DESC LIMIT 1000
      ), grouped AS (
        SELECT a.id, a.language, a.query, a.best_score AS "bestScore", a.created_at AS "lastSeenAt",
          (SELECT count(*) FROM recent b WHERE ${this.#same()}) AS count,
          EXISTS (SELECT 1 FROM recent b WHERE ${this.#same()}
            AND (b.created_at, b.id) > (a.created_at, a.id)) AS repeated
        FROM recent a
      )
      SELECT id, language, query, "bestScore", "lastSeenAt", count FROM grouped
      WHERE NOT repeated ORDER BY count DESC, "lastSeenAt" DESC LIMIT ${limit}
    `.execute(this.#database.db);
    return rows;
  }

  async resolveGap(id: ID, documentId: ID): Promise<void> {
    await sql`
      UPDATE knowledge_gaps b SET resolved_by_document_id = ${documentId}
      FROM knowledge_gaps a WHERE a.id = ${id} AND ${this.#same()}
    `.execute(this.#database.db);
  }

  async deleteGap(id: ID): Promise<void> {
    await sql`
      DELETE FROM knowledge_gaps b USING knowledge_gaps a WHERE a.id = ${id} AND ${this.#same()}
    `.execute(this.#database.db);
  }

  async suggestions(
    status: KnowledgeSuggestion['status'] | undefined,
    page: PageRequest,
  ): Promise<Page<KnowledgeSuggestion>> {
    let select = this.#database.db.selectFrom('knowledgeSuggestions').selectAll();
    if (status) select = select.where('status', '=', status);
    if (page.cursor) select = select.where('id', '<', decodeCursor(page.cursor, 1)[0]!);
    const rows = await select
      .orderBy('id', 'desc')
      .limit(page.limit + 1)
      .execute();
    return toPage(rows, page.limit, (row) => [row.id]);
  }

  async findSuggestion(id: ID): Promise<KnowledgeSuggestion | null> {
    const row = await this.#database.db
      .selectFrom('knowledgeSuggestions')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async insertSuggestion(suggestion: KnowledgeSuggestion): Promise<void> {
    await this.#database.db.insertInto('knowledgeSuggestions').values(suggestion).execute();
  }

  async reviewSuggestion(
    id: ID,
    review: { status: 'accepted' | 'dropped'; reviewedBy: ID; documentId: ID | null },
  ): Promise<void> {
    await this.#database.db
      .updateTable('knowledgeSuggestions')
      .set(review)
      .where('id', '=', id)
      .execute();
  }

  async hasSuggestionFor(source: { ticketId: ID } | { gapId: ID }): Promise<boolean> {
    const select = this.#database.db.selectFrom('knowledgeSuggestions').select('id');
    const row = await (
      'ticketId' in source
        ? select.where('sourceTicketId', '=', source.ticketId)
        : select.where('sourceGapId', '=', source.gapId)
    ).executeTakeFirst();
    return row !== undefined;
  }

  /** Condition under which the questions `a` and `b` say the same thing. */
  #same() {
    return sql`(a.language = b.language AND (lower(a.query) = lower(b.query) OR CASE
      WHEN a.index_id = b.index_id THEN 1 - (a.embedding <=> b.embedding) > ${SAME_QUESTION}
      ELSE false END))`;
  }
}
