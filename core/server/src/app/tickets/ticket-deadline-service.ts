import type { ID } from '../../domain/ids.ts';
import type { Job } from '../../domain/job.ts';
import type { JobHandler } from '../jobs/job-runner.ts';
import type { TicketService } from './ticket-service.ts';

/** Runs the deadlines of the tickets when their time comes. */
export class TicketDeadlineService implements JobHandler {
  readonly #tickets: TicketService;

  constructor(tickets: TicketService) {
    this.#tickets = tickets;
  }

  async handle(job: Job): Promise<void> {
    const { payload } = job;
    const ticketId = payload['ticketId'] as ID;
    const date = (name: string): Date => new Date(payload[name] as string);
    if (job.kind === 'ticket.autosolve') await this.#tickets.autoSolve(ticketId, date('since'));
    if (job.kind === 'ticket.close') await this.#tickets.autoClose(ticketId, date('solvedAt'));
    if (job.kind === 'ticket.overdue') {
      await this.#tickets.markOverdue(ticketId, date('waitingSince'));
    }
  }
}
