import { forbidden } from '../../domain/errors.ts';
import { INBOX_CHANNEL, ticketChannel } from '../../domain/events.ts';
import type { ID } from '../../domain/ids.ts';
import type { RealtimeBroker } from '../../domain/ports/platform.ts';
import type { Principal } from '../../domain/principal.ts';
import type { TicketReader, TicketService } from '../tickets/ticket-service.ts';

/** Something changed: the page reads the ticket again, with its own rights. */
export interface LiveUpdate {
  event: string;
  ticketId: ID;
}

/** Tells open pages that a ticket changed. An update holds no content, only what to read again. */
export class LiveUpdateService {
  readonly #broker: RealtimeBroker;
  readonly #tickets: TicketService;

  constructor(broker: RealtimeBroker, tickets: TicketService) {
    this.#broker = broker;
    this.#tickets = tickets;
  }

  /** Follows one ticket. @throws DomainError when the reader may not see it. */
  async ticket(
    reader: TicketReader,
    id: ID,
    signal: AbortSignal,
  ): Promise<AsyncIterable<LiveUpdate>> {
    const ticket = await this.#tickets.find(reader, id);
    const updates = this.#broker.subscribe(ticketChannel(ticket.id), signal);
    return updates as unknown as AsyncIterable<LiveUpdate>;
  }

  /** Follows every ticket, for the staff. */
  inbox(principal: Principal, signal: AbortSignal): AsyncIterable<LiveUpdate> {
    if (principal.kind !== 'staff') throw forbidden();
    return this.#broker.subscribe(INBOX_CHANNEL, signal) as unknown as AsyncIterable<LiveUpdate>;
  }
}
