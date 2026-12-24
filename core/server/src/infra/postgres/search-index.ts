import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { newId, type ID } from '../../domain/ids.ts';
import type { Chunk, Passage } from '../../domain/knowledge.ts';
import type { Language } from '../../domain/language.ts';
import type { EmbeddingIndex, SearchIndex, SearchRequest } from '../../domain/ports/knowledge.ts';
import type { Database } from './database.ts';

/** Text search configuration of PostgreSQL for each language it knows. */
const TEXT_CONFIGS: Record<string, string> = {
  ar: 'arabic',
  ca: 'catalan',
  da: 'danish',
  de: 'german',
  el: 'greek',
  en: 'english',
  es: 'spanish',
  eu: 'basque',
  fi: 'finnish',
  fr: 'french',
  ga: 'irish',
  hi: 'hindi',
  hu: 'hungarian',
  hy: 'armenian',
  id: 'indonesian',
  it: 'italian',
  lt: 'lithuanian',
  ne: 'nepali',
  nl: 'dutch',
  no: 'norwegian',
  pt: 'portuguese',
  ro: 'romanian',
  ru: 'russian',
  sr: 'serbian',
  sv: 'swedish',
  ta: 'tamil',
  tr: 'turkish',
  yi: 'yiddish',
};
/** Rows each of the two searches brings to the final ranking. */
const CANDIDATES = 40;
/** Constant of the reciprocal rank fusion. */
const FUSION = 60;

/** Writes a vector as pgvector reads it. */
export function vectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}

/** Hybrid search: PostgreSQL full-text search and pgvector, merged by their ranks. */
export class PgSearchIndex implements SearchIndex {
  readonly #database: Database;
  readonly #minSimilarity: number;

  /** @param minSimilarity under it, a passage has nothing to do with the question. */
  constructor(database: Database, minSimilarity: number) {
    this.#database = database;
    this.#minSimilarity = minSimilarity;
  }

  async replaceChunks(
    documentId: ID,
    language: Language,
    chunks: Chunk[],
    now: Date,
  ): Promise<void> {
    const config = TEXT_CONFIGS[language.slice(0, 2)] ?? 'simple';
    await this.#database.withinTx(async () => {
      const { db } = this.#database;
      const known = await db
        .selectFrom('knowledgeChunks')
        .select(['id', 'contentHash'])
        .where('documentId', '=', documentId)
        .execute();
      // A passage that did not change keeps its row, hence its vectors
      const reusable = new Map(known.map((row) => [row.contentHash.toString('hex'), row.id]));
      const rows = chunks.map((chunk, position) => {
        const contentHash = createHash('sha256')
          .update(`${config}\n${chunk.heading ?? ''}\n${chunk.content}`)
          .digest();
        const key = contentHash.toString('hex');
        const id = reusable.get(key);
        reusable.delete(key);
        return { ...chunk, position, contentHash, id };
      });
      const kept = rows.flatMap((row) => (row.id ? [row.id] : []));
      await db
        .deleteFrom('knowledgeChunks')
        .where('documentId', '=', documentId)
        .$if(kept.length > 0, (query) => query.where('id', 'not in', kept))
        .execute();
      // Free the positions first: two kept passages may have swapped theirs
      await sql`UPDATE knowledge_chunks SET position = -position - 1
        WHERE document_id = ${documentId}`.execute(db);
      for (const { id, ...row } of rows) {
        if (id) {
          await db
            .updateTable('knowledgeChunks')
            .set({ position: row.position })
            .where('id', '=', id)
            .execute();
        } else {
          await db
            .insertInto('knowledgeChunks')
            .values({ ...row, id: newId(), documentId, tsConfig: config, createdAt: now })
            .execute();
        }
      }
    });
  }

  async search(request: SearchRequest): Promise<Passage[]> {
    if (request.collectionIds.length === 0) return [];
    const { query, language, collectionIds, semantic, limit } = request;
    const config = TEXT_CONFIGS[language.slice(0, 2)] ?? 'simple';
    const scope = sql`d.status = 'published' AND d.language = ${language}
      AND d.collection_id = ANY(${collectionIds}::uuid[])`;
    const nearest = semantic
      ? sql`SELECT c.id, 1 - (e.embedding <=> ${vectorLiteral(semantic.vector)}::vector) AS score
          FROM chunk_embeddings e
          JOIN knowledge_chunks c ON c.id = e.chunk_id
          JOIN knowledge_documents d ON d.id = c.document_id
          WHERE e.index_id = ${semantic.indexId} AND ${scope}
          ORDER BY e.embedding <=> ${vectorLiteral(semantic.vector)}::vector LIMIT ${CANDIDATES}`
      : sql`SELECT NULL::uuid AS id, NULL::float8 AS score WHERE false`;
    const { rows } = await sql<Passage>`
      WITH question AS (
        -- Any of the words is enough: a question rarely holds every word of its answer
        SELECT replace(plainto_tsquery(${config}::regconfig, ${query})::text, ' & ', ' | ')::tsquery AS words
      ), text_hits AS (
        SELECT c.id, ts_rank_cd(c.search, words, 32) AS score
        FROM knowledge_chunks c JOIN knowledge_documents d ON d.id = c.document_id, question
        WHERE c.search @@ words AND ${scope}
        ORDER BY score DESC LIMIT ${CANDIDATES}
      ), vector_hits AS (${nearest}), ranked AS (
        SELECT id, score, 1.0 / (${FUSION} + row_number() OVER (ORDER BY score DESC)) AS points
        FROM text_hits
        UNION ALL
        SELECT id, score, 1.0 / (${FUSION} + row_number() OVER (ORDER BY score DESC))
        FROM vector_hits WHERE score >= ${this.#minSimilarity}
      ), merged AS (
        SELECT id, sum(points) AS points, max(score) AS score FROM ranked GROUP BY id
      )
      SELECT d.id AS "documentId", d.title, c.heading, c.content, d.source_url AS "sourceUrl",
        round(m.score::numeric, 3)::float8 AS score
      FROM merged m JOIN knowledge_chunks c ON c.id = m.id
      JOIN knowledge_documents d ON d.id = c.document_id
      ORDER BY m.points DESC, c.id LIMIT ${limit}
    `.execute(this.#database.db);
    return rows;
  }

  indexes(): Promise<EmbeddingIndex[]> {
    return this.#database.db
      .selectFrom('embeddingIndexes')
      .selectAll()
      .orderBy('createdAt')
      .$castTo<EmbeddingIndex>()
      .execute();
  }

  async createIndex(index: EmbeddingIndex): Promise<void> {
    await this.#database.db.insertInto('embeddingIndexes').values(index).execute();
  }

  async activate(id: ID, now: Date): Promise<void> {
    await this.#database.withinTx(async () => {
      const { db } = this.#database;
      await db.deleteFrom('embeddingIndexes').where('id', '!=', id).execute();
      await db
        .updateTable('embeddingIndexes')
        .set({ status: 'active', activatedAt: now })
        .where('id', '=', id)
        .execute();
    });
  }

  async deleteIndex(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('embeddingIndexes').where('id', '=', id).execute();
  }

  async missing(
    indexId: ID,
    documentId: ID | null,
    limit: number,
  ): Promise<{ id: ID; text: string }[]> {
    const { rows } = await sql<{ id: ID; text: string }>`
      SELECT c.id, concat_ws(E'\n', d.title, c.heading, c.content) AS text
      FROM knowledge_chunks c JOIN knowledge_documents d ON d.id = c.document_id
      WHERE NOT EXISTS (
        SELECT 1 FROM chunk_embeddings e WHERE e.chunk_id = c.id AND e.index_id = ${indexId}
      ) AND (${documentId}::uuid IS NULL OR c.document_id = ${documentId})
      ORDER BY c.id LIMIT ${limit}
    `.execute(this.#database.db);
    return rows;
  }

  async progress(indexId: ID): Promise<{ total: number; done: number }> {
    const { rows } = await sql<{ total: number; done: number }>`
      SELECT (SELECT count(*) FROM knowledge_chunks) AS total,
        (SELECT count(*) FROM chunk_embeddings WHERE index_id = ${indexId}) AS done
    `.execute(this.#database.db);
    return rows[0]!;
  }

  async saveVectors(indexId: ID, vectors: { chunkId: ID; vector: number[] }[]): Promise<void> {
    const ids = vectors.map((item) => item.chunkId);
    const literals = vectors.map((item) => vectorLiteral(item.vector));
    // A passage may have been replaced while its vector was computed: the join leaves it out
    await sql`
      INSERT INTO chunk_embeddings (chunk_id, index_id, embedding)
      SELECT c.id, ${indexId}, v.vector::vector
      FROM unnest(${ids}::uuid[], ${literals}::text[]) AS v (id, vector)
      JOIN knowledge_chunks c ON c.id = v.id
      ON CONFLICT DO NOTHING
    `.execute(this.#database.db);
  }
}
