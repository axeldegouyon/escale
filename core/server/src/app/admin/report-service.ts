import type { CounterRepository, ReportRepository } from '../../domain/ports/admin.ts';
import type { ID } from '../../domain/ids.ts';
import { invalid } from '../../domain/errors.ts';
import {
  resolutionFigures,
  type ActionFigures,
  type OpinionFigures,
  type Report,
  type ResolutionFigures,
} from '../../domain/report.ts';
import type { KnowledgeService } from '../knowledge/knowledge-service.ts';

const MAX_DAYS = 400;
const GAPS = 20;

/** Checks the dates of a report. @throws DomainError when they are reversed or too far apart. */
export function assertPeriod(from: string, to: string): void {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (Number.isNaN(days) || days < 0) throw invalid('from', 'It must be before the last day');
  if (days > MAX_DAYS) throw invalid('from', `A report covers at most ${MAX_DAYS} days`);
}

/** Tells whether the agents work, from daily counters that hold no identity. */
export class ReportService {
  readonly #counters: CounterRepository;
  readonly #reports: ReportRepository;
  readonly #knowledge: KnowledgeService;

  constructor(counters: CounterRepository, reports: ReportRepository, knowledge: KnowledgeService) {
    this.#counters = counters;
    this.#reports = reports;
    this.#knowledge = knowledge;
  }

  /** Builds the report of a period, both days included. */
  async report(from: string, to: string): Promise<Report> {
    assertPeriod(from, to);
    const [byProfile, byProcedure, reopened, created, ratings, actions, ticketTimes, gaps] =
      await Promise.all([
        this.resolution('profile', from, to),
        this.resolution('procedure', from, to),
        this.#total('tickets_reopened', from, to),
        this.#total('tickets_created', from, to),
        this.#counters.sum('ratings', from, to),
        this.#actions(from, to),
        this.#reports.ticketTimes(from, to),
        this.#knowledge.gaps(GAPS),
      ]);
    const sum = (field: 'started' | 'confirmed' | 'handedOver'): number =>
      byProfile.reduce((total, line) => total + line[field], 0);
    const opinions = (kind: string): OpinionFigures => {
      const count = (value: string): number =>
        ratings.find((row) => row.dimension === `${kind}:${value}`)?.value ?? 0;
      return { helpful: count('helpful'), notHelpful: count('not_helpful') };
    };
    return {
      from,
      to,
      overall: resolutionFigures('all', {
        started: sum('started'),
        confirmed: sum('confirmed'),
        handedOver: sum('handedOver'),
        reopened,
      }),
      byProfile,
      byProcedure,
      actions,
      ticketTimes,
      ticketsCreated: created,
      ticketsReopened: reopened,
      ratings: { answers: opinions('answer'), tickets: opinions('ticket') },
      gaps,
    };
  }

  /**
   * Gives how conversations ended for each profile, procedure or topic.
   * @param reopened tickets reopened within 7 days, by name; a reopened ticket was not solved.
   */
  async resolution(
    kind: 'profile' | 'procedure' | 'topic',
    from: string,
    to: string,
    reopened: ReadonlyMap<ID, number> = new Map(),
  ): Promise<ResolutionFigures[]> {
    const read = async (metric: string): Promise<Map<string, number>> => {
      const rows = await this.#counters.sum(metric, from, to);
      return new Map(
        rows
          .filter((row) => row.dimension.startsWith(`${kind}:`))
          .map((row) => [row.dimension.slice(kind.length + 1), row.value]),
      );
    };
    const [started, confirmed, handedOver] = await Promise.all([
      read('conversations_started'),
      read('conversations_resolved'),
      read('conversations_handed_over'),
    ]);
    const names = new Set([...started.keys(), ...confirmed.keys(), ...handedOver.keys()]);
    return [...names].sort().map((name) =>
      resolutionFigures(name, {
        started: started.get(name) ?? 0,
        confirmed: confirmed.get(name) ?? 0,
        handedOver: handedOver.get(name) ?? 0,
        reopened: reopened.get(name) ?? 0,
      }),
    );
  }

  async #actions(from: string, to: string): Promise<ActionFigures[]> {
    const fields = ['proposed', 'confirmed', 'executed', 'rejected', 'failed'] as const;
    const byTool = new Map<string, ActionFigures>();
    const counters = await Promise.all(
      fields.map((field) => this.#counters.sum(`actions_${field}`, from, to)),
    );
    for (const [index, field] of fields.entries()) {
      for (const { dimension, value } of counters[index]!) {
        const line = byTool.get(dimension) ?? {
          tool: dimension,
          proposed: 0,
          confirmed: 0,
          executed: 0,
          rejected: 0,
          failed: 0,
        };
        line[field] = value;
        byTool.set(dimension, line);
      }
    }
    return [...byTool.values()].sort((a, b) => b.proposed - a.proposed);
  }

  async #total(metric: string, from: string, to: string): Promise<number> {
    const rows = await this.#counters.sum(metric, from, to);
    return rows.reduce((total, row) => total + row.value, 0);
  }
}
