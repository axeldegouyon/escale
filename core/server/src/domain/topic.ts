import type { ID } from './ids.ts';

/** What conversations are about, without any trace of who had them. */
export interface Topic {
  id: ID;
  name: string;
  description: string | null;
  status: 'suggested' | 'active' | 'merged' | 'dropped';
  mergedIntoId: ID | null;
  createdAt: Date;
}
