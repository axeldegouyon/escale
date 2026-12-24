import type { ID } from './ids.ts';
import type { Audience } from './principal.ts';
import type { Procedure, ProcedureInput } from './procedure.ts';

export type HandoverRule =
  | { kind: 'keyword'; value: string }
  | { kind: 'category'; value: string }
  | { kind: 'negative_feedback' };

/** One version of the agent of an audience. A conversation keeps the version it started with. */
export interface AgentProfile {
  id: ID;
  profileId: ID;
  audience: Audience;
  version: number;
  name: string;
  systemPrompt: string;
  modelTask: string;
  maxSteps: number;
  maxTokensPerTurn: number;
  handoverRules: HandoverRule[];
  autonomousTicketCategories: string[];
  toolIds: ID[];
  collectionIds: ID[];
  procedures: Procedure[];
  createdAt: Date;
  publishedAt: Date | null;
  published: boolean;
}

export interface AgentProfileInput {
  name: string;
  systemPrompt: string;
  maxSteps: number;
  maxTokensPerTurn: number;
  handoverRules: HandoverRule[];
  autonomousTicketCategories: string[];
  toolIds: ID[];
  collectionIds: ID[];
  procedures: ProcedureInput[];
}
