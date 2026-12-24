import type { ID } from './ids.ts';
import type { KnowledgeGap } from './ports/knowledge.ts';

/** How the conversations of one profile, procedure or topic ended. */
export interface ResolutionFigures {
  name: string;
  started: number;
  /** Confirmed by the customer. */
  confirmed: number;
  handedOver: number;
  /** Neither confirmed nor handed over. */
  unconfirmed: number;
  /** Share of the conversations solved by the agent and not reopened; `null` without any. */
  resolutionRate: number | null;
  handoverRate: number | null;
}

export interface ActionFigures {
  tool: string;
  proposed: number;
  confirmed: number;
  executed: number;
  rejected: number;
  failed: number;
}

/** Times of the tickets of one category, solved by one kind of actor, in seconds. */
export interface TicketTimes {
  category: string;
  solvedBy: string | null;
  tickets: number;
  firstResponseMedian: number | null;
  firstResponseP90: number | null;
  resolutionMedian: number | null;
  resolutionP90: number | null;
}

export interface OpinionFigures {
  helpful: number;
  notHelpful: number;
}

export interface Report {
  from: string;
  to: string;
  overall: ResolutionFigures;
  byProfile: ResolutionFigures[];
  byProcedure: ResolutionFigures[];
  actions: ActionFigures[];
  ticketTimes: TicketTimes[];
  ticketsCreated: number;
  ticketsReopened: number;
  ratings: { answers: OpinionFigures; tickets: OpinionFigures };
  gaps: KnowledgeGap[];
}

export interface TopicFigures extends ResolutionFigures {
  /** `null` for the requests that match no topic. */
  topicId: ID | null;
  samples: { id: ID; label: string; subject: string | null }[];
}

/** Computes the rates of a line of a report. */
export function resolutionFigures(
  name: string,
  counts: { started: number; confirmed: number; handedOver: number; reopened: number },
): ResolutionFigures {
  const { started, confirmed, handedOver, reopened } = counts;
  // A conversation can end the day after it started, so a short period may count more ends
  const total = Math.max(started, confirmed + handedOver);
  const rate = (count: number): number | null =>
    total === 0 ? null : Math.round((Math.max(0, count) / total) * 1_000) / 1_000;
  return {
    name,
    started: total,
    confirmed,
    handedOver,
    unconfirmed: total - confirmed - handedOver,
    resolutionRate: rate(confirmed - reopened),
    handoverRate: rate(handedOver),
  };
}
