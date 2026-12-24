import type { ID } from './ids.ts';
import type { Language } from './language.ts';

export interface KnowledgeCollection {
  id: ID;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type DocumentStatus = 'draft' | 'published' | 'archived';

export interface KnowledgeDocument {
  id: ID;
  collectionId: ID;
  externalRef: string | null;
  language: Language;
  title: string;
  bodyMarkdown: string;
  sourceUrl: string | null;
  status: DocumentStatus;
  tags: string[];
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Chunk {
  heading: string | null;
  content: string;
}

export interface Passage {
  documentId: ID;
  title: string;
  heading: string | null;
  content: string;
  sourceUrl: string | null;
  score: number;
}

export interface KnowledgeSuggestion {
  id: ID;
  sourceTicketId: ID | null;
  sourceGapId: ID | null;
  collectionId: ID;
  language: Language;
  title: string;
  bodyMarkdown: string;
  status: 'pending' | 'accepted' | 'dropped';
  piiFlagged: boolean;
  documentId: ID | null;
  createdAt: Date;
}

const CHUNK_CHARS = 1_600;

/** Splits a Markdown document into passages, along its headings and then its paragraphs. */
export function splitIntoChunks(markdown: string): Chunk[] {
  const chunks: Chunk[] = [];
  let heading: string | null = null;
  let buffer = '';
  const flush = (): void => {
    if (buffer.trim() !== '') chunks.push({ heading, content: buffer.trim() });
    buffer = '';
  };
  for (const block of markdown.replaceAll('\r\n', '\n').split(/\n{2,}|\n(?=#{1,6} )/)) {
    const title = /^#{1,6} +(.+)/.exec(block.trim());
    if (title) {
      flush();
      heading = title[1]!.trim();
      buffer = block.trim().split('\n').slice(1).join('\n');
      continue;
    }
    for (let start = 0; start < block.length; start += CHUNK_CHARS) {
      const part = block.slice(start, start + CHUNK_CHARS);
      if (buffer.length + part.length > CHUNK_CHARS) flush();
      buffer += `${buffer === '' ? '' : '\n\n'}${part}`;
    }
  }
  flush();
  return chunks;
}
