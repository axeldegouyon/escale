import { sql } from 'kysely';
import type { AgentRunSummary } from '../../domain/conversation.ts';
import type { ID } from '../../domain/ids.ts';
import { decodeCursor, toPage, type Page, type PageRequest } from '../../domain/page.ts';
import type {
  NewTicket,
  SavedReply,
  TicketFilter,
  TicketRepository,
  TicketView,
} from '../../domain/ports/tickets.ts';
import type { Ticket, TicketCategory, TicketEvent, TicketMessage } from '../../domain/ticket.ts';
import { jsonb, type Database } from './database.ts';
import { likePattern } from './like.ts';

/** Columns of a ticket, without the search one. */
const TICKET_COLUMNS = [
  'id',
  'number',
  'customerId',
  'categoryId',
  'status',
  'subject',
  'language',
  'channel',
  'assigneeId',
  'topicId',
  'summary',
  'handoverReason',
  'previousTicketId',
  'mergedIntoId',
  'lastReplyBy',
  'waitingSince',
  'firstResponseAt',
  'overdueAlertedAt',
  'solvedAt',
  'solvedBy',
  'closedAt',
  'erasedAt',
  'createdAt',
  'updatedAt',
] as const;
const MESSAGE_COLUMNS = [
  'id',
  'ticketId',
  'authorKind',
  'authorStaffId',
  'visibility',
  'origin',
  'body',
  'runId',
  'aiSources',
  'createdAt',
] as const;

export class PgTicketRepository implements TicketRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async insert(ticket: NewTicket, now: Date): Promise<void> {
    await this.#database.db
      .insertInto('tickets')
      .values({ ...ticket, createdAt: now, updatedAt: now })
      .execute();
  }

  async find(id: ID): Promise<TicketView | null> {
    return (await this.#views().where('tickets.id', '=', id).executeTakeFirst()) ?? null;
  }

  async findByNumber(number: number): Promise<TicketView | null> {
    return (await this.#views().where('number', '=', number).executeTakeFirst()) ?? null;
  }

  async lock(id: ID): Promise<Ticket | null> {
    const row = await this.#database.db
      .selectFrom('tickets')
      .select(TICKET_COLUMNS)
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    return row ?? null;
  }

  async update(id: ID, changes: Partial<Ticket>, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('tickets')
      .set({ ...changes, updatedAt: now })
      .where('id', '=', id)
      .execute();
  }

  async list(filter: TicketFilter, page: PageRequest): Promise<Page<TicketView>> {
    let select = this.#views();
    if (filter.customerId) select = select.where('customerId', '=', filter.customerId);
    if (filter.status) select = select.where('tickets.status', '=', filter.status);
    if (filter.isOver !== undefined) {
      select = select.where('tickets.status', filter.isOver ? '=' : '!=', 'closed');
    }
    if (filter.assigneeId === null) select = select.where('assigneeId', 'is', null);
    else if (filter.assigneeId) select = select.where('assigneeId', '=', filter.assigneeId);
    if (filter.categoryId) select = select.where('categoryId', '=', filter.categoryId);
    if (filter.topicId) select = select.where('topicId', '=', filter.topicId);
    if (filter.language) select = select.where('tickets.language', '=', filter.language);
    if (filter.query) {
      const text = filter.query.trim();
      const number = /^(?:[a-z]+-)?(\d{1,12})$/i.exec(text)?.[1];
      select = select.where((eb) =>
        eb.or([
          ...(number ? [eb('number', '=', Number(number))] : []),
          eb('customers.name', 'ilike', likePattern(text)),
          eb('customers.email', 'ilike', likePattern(text)),
          eb('customers.externalId', '=', text),
          // The driver sends the text apart from the SQL, which is no HTML either
          // nosemgrep: javascript.express.security.injection.raw-html-format.raw-html-format
          sql<boolean>`subject_search @@ plainto_tsquery('simple', ${text})`,
          sql<boolean>`EXISTS (SELECT 1 FROM ticket_messages m WHERE m.ticket_id = tickets.id
            AND m.body_search @@ plainto_tsquery('simple', ${text}))`,
        ]),
      );
    }
    if (filter.tab === 'approvals') {
      select = select.where(
        sql<boolean>`EXISTS (SELECT 1 FROM pending_actions a
          WHERE a.ticket_id = tickets.id AND a.status = 'awaiting_approval')`,
      );
    }
    if (filter.tab === 'overdue') {
      select = select
        .where('overdueAlertedAt', 'is not', null)
        .where('tickets.status', '=', 'open');
    }
    if (filter.tab === 'waiting' || filter.tab === 'overdue') {
      // Those who have waited the longest come first
      if (filter.tab === 'waiting') {
        select = select.where('tickets.status', '=', 'open').where('waitingSince', 'is not', null);
      }
      if (page.cursor) {
        const [since, id] = decodeCursor(page.cursor, 2);
        select = select.where(
          sql<boolean>`(waiting_since, tickets.id) > (${since}::timestamptz, ${id}::uuid)`,
        );
      }
      const rows = await select
        .orderBy('waitingSince')
        .orderBy('tickets.id')
        .limit(page.limit + 1)
        .execute();
      return toPage(rows, page.limit, (row) => [
        (row.waitingSince ?? row.createdAt).toISOString(),
        row.id,
      ]);
    }
    if (page.cursor) select = select.where('tickets.id', '<', decodeCursor(page.cursor, 1)[0]!);
    const rows = await select
      .orderBy('tickets.id', 'desc')
      .limit(page.limit + 1)
      .execute();
    return toPage(rows, page.limit, (row) => [row.id]);
  }

  solvedByStaff(since: Date, limit: number): Promise<TicketView[]> {
    return this.#views()
      .where('solvedAt', '>=', since)
      .where('solvedBy', '=', 'staff')
      .where('customerId', 'is not', null)
      .orderBy('solvedAt')
      .limit(limit)
      .execute();
  }

  async counts(): Promise<Record<'waiting' | 'approvals' | 'overdue', number>> {
    const { rows } = await sql<Record<'waiting' | 'approvals' | 'overdue', number>>`
      SELECT
        (SELECT count(*) FROM tickets
          WHERE status = 'open' AND waiting_since IS NOT NULL) AS waiting,
        (SELECT count(DISTINCT ticket_id) FROM pending_actions
          WHERE status = 'awaiting_approval') AS approvals,
        (SELECT count(*) FROM tickets
          WHERE status = 'open' AND overdue_alerted_at IS NOT NULL) AS overdue
    `.execute(this.#database.db);
    return rows[0]!;
  }

  async delete(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('tickets').where('id', '=', id).execute();
  }

  async messages(ticketId: ID, visibility: 'public' | 'all'): Promise<TicketMessage[]> {
    let select = this.#database.db
      .selectFrom('ticketMessages')
      .select(MESSAGE_COLUMNS)
      .select((eb) =>
        eb
          .selectFrom('staffUsers')
          .select('staffUsers.name')
          .whereRef('staffUsers.id', '=', 'authorStaffId')
          .as('authorName'),
      )
      .where('ticketId', '=', ticketId);
    // Internal notes are left out by the query itself, not by the screen
    if (visibility === 'public') select = select.where('visibility', '=', 'public');
    return select.orderBy('createdAt').orderBy('id').$castTo<TicketMessage>().execute();
  }

  async findMessage(id: ID): Promise<TicketMessage | null> {
    const row = await this.#database.db
      .selectFrom('ticketMessages')
      .select(MESSAGE_COLUMNS)
      .where('id', '=', id)
      .$castTo<TicketMessage>()
      .executeTakeFirst();
    return row ?? null;
  }

  async lastReplyAt(ticketId: ID): Promise<Date | null> {
    const row = await this.#database.db
      .selectFrom('ticketMessages')
      .select('createdAt')
      .where('ticketId', '=', ticketId)
      .where('visibility', '=', 'public')
      .where('origin', '!=', 'system')
      .orderBy('createdAt', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row?.createdAt ?? null;
  }

  async insertMessages(messages: Omit<TicketMessage, 'authorName'>[]): Promise<void> {
    if (messages.length === 0) return;
    await this.#database.db
      .insertInto('ticketMessages')
      .values(messages.map((message) => ({ ...message, aiSources: jsonb(message.aiSources) })))
      .execute();
  }

  async updateMessage(id: ID, changes: Partial<TicketMessage>): Promise<void> {
    const { aiSources, authorName: _authorName, ...values } = changes;
    await this.#database.db
      .updateTable('ticketMessages')
      .set({ ...values, ...(aiSources === undefined ? {} : { aiSources: jsonb(aiSources) }) })
      .where('id', '=', id)
      .execute();
  }

  async deleteMessage(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('ticketMessages').where('id', '=', id).execute();
  }

  events(ticketId: ID): Promise<TicketEvent[]> {
    return this.#database.db
      .selectFrom('ticketEvents')
      .selectAll()
      .where('ticketId', '=', ticketId)
      .orderBy('id')
      .$castTo<TicketEvent>()
      .execute();
  }

  async insertEvent(event: TicketEvent): Promise<void> {
    await this.#database.db
      .insertInto('ticketEvents')
      .values({ ...event, data: jsonb(event.data) })
      .execute();
  }

  async moveContent(from: ID, to: ID): Promise<void> {
    for (const table of ['ticketMessages', 'agentRuns', 'attachments', 'pendingActions'] as const) {
      await this.#database.db
        .updateTable(table)
        .set({ ticketId: to })
        .where('ticketId', '=', from)
        .execute();
    }
  }

  async runs(ticketId: ID): Promise<AgentRunSummary[]> {
    const rows = await this.#database.db
      .selectFrom('agentRuns')
      .selectAll()
      .where('ticketId', '=', ticketId)
      .orderBy('startedAt')
      .execute();
    return rows.map(({ ticketId: _ticketId, ...run }) => ({
      ...run,
      startedAt: run.startedAt.getTime(),
      finishedAt: run.finishedAt?.getTime() ?? null,
    }));
  }

  async saveRuns(ticketId: ID, runs: readonly AgentRunSummary[]): Promise<void> {
    if (runs.length === 0) return;
    const values = runs.map((run) => ({
      ...run,
      ticketId,
      startedAt: new Date(run.startedAt),
      finishedAt: run.finishedAt === null ? null : new Date(run.finishedAt),
    }));
    // Only what changes while a run goes on
    const changing = [
      ...(['ticketId', 'model', 'status', 'steps', 'tainted', 'inputTokens'] as const),
      ...(['outputTokens', 'costMicros', 'errorCode', 'finishedAt'] as const),
    ];
    await this.#database.db
      .insertInto('agentRuns')
      .values(values)
      .onConflict((conflict) =>
        conflict
          .column('id')
          .doUpdateSet((eb) =>
            Object.fromEntries(changing.map((column) => [column, eb.ref(`excluded.${column}`)])),
          ),
      )
      .execute();
  }

  async findRunTicket(runId: ID): Promise<ID | null> {
    const row = await this.#database.db
      .selectFrom('agentRuns')
      .select('ticketId')
      .where('id', '=', runId)
      .executeTakeFirst();
    return row?.ticketId ?? null;
  }

  categories(): Promise<TicketCategory[]> {
    return this.#database.db
      .selectFrom('ticketCategories')
      .select(['id', 'key', 'labels', 'sensitive', 'agentHint', 'position', 'active'])
      .orderBy('position')
      .orderBy('key')
      .$castTo<TicketCategory>()
      .execute();
  }

  async findCategory(id: ID): Promise<TicketCategory | null> {
    return (await this.categories()).find((category) => category.id === id) ?? null;
  }

  async insertCategory(category: TicketCategory, now: Date): Promise<void> {
    await this.#database.db
      .insertInto('ticketCategories')
      .values({ ...category, labels: jsonb(category.labels), createdAt: now })
      .onConflict((conflict) => conflict.column('key').doNothing())
      .execute();
  }

  async updateCategory(id: ID, changes: Partial<TicketCategory>): Promise<void> {
    const { labels, ...values } = changes;
    await this.#database.db
      .updateTable('ticketCategories')
      .set({ ...values, ...(labels === undefined ? {} : { labels: jsonb(labels) }) })
      .where('id', '=', id)
      .execute();
  }

  savedReplies(): Promise<SavedReply[]> {
    return this.#database.db
      .selectFrom('savedReplies')
      .select(['id', 'title', 'body', 'language', 'updatedAt'])
      .orderBy('title')
      .execute();
  }

  async saveReply(reply: SavedReply, staffId: ID | null): Promise<void> {
    const { id: _id, ...values } = reply;
    await this.#database.db
      .insertInto('savedReplies')
      .values({ ...reply, createdBy: staffId, createdAt: reply.updatedAt })
      .onConflict((conflict) => conflict.column('id').doUpdateSet(values))
      .execute();
  }

  async deleteReply(id: ID): Promise<boolean> {
    const { numDeletedRows } = await this.#database.db
      .deleteFrom('savedReplies')
      .where('id', '=', id)
      .executeTakeFirst();
    return numDeletedRows > 0n;
  }

  async saveRating(rating: {
    id: ID;
    customerId: ID;
    messageId: ID | null;
    ticketId: ID | null;
    helpful: boolean;
    comment: string | null;
    createdAt: Date;
  }): Promise<boolean> {
    const { helpful, comment, createdAt } = rating;
    const row = await this.#database.db
      .insertInto('ratings')
      .values(rating)
      .onConflict((conflict) =>
        conflict
          .column(rating.messageId ? 'messageId' : 'ticketId')
          .doUpdateSet({ helpful, comment, createdAt })
          // An answer of someone else keeps its rating
          .where('ratings.customerId', '=', rating.customerId),
      )
      .returning('id')
      .executeTakeFirst();
    // A replaced rating keeps the ID it was given the first time
    return row?.id === rating.id;
  }

  async rating(ticketId: ID): Promise<{ helpful: boolean; comment: string | null } | null> {
    const row = await this.#database.db
      .selectFrom('ratings')
      .select(['helpful', 'comment'])
      .where('ticketId', '=', ticketId)
      .executeTakeFirst();
    return row ?? null;
  }

  #views() {
    return this.#database.db
      .selectFrom('tickets')
      .innerJoin('ticketCategories', 'ticketCategories.id', 'categoryId')
      .leftJoin('customers', 'customers.id', 'customerId')
      .leftJoin('staffUsers', 'staffUsers.id', 'assigneeId')
      .select(TICKET_COLUMNS.map((column) => `tickets.${column}` as const))
      .select([
        'ticketCategories.key as categoryKey',
        'staffUsers.name as assigneeName',
        'customers.name as customerName',
        'customers.email as customerEmail',
        sql<number>`(SELECT count(*) FROM pending_actions a
          WHERE a.ticket_id = tickets.id AND a.status = 'awaiting_approval')`.as(
          'pendingApprovals',
        ),
      ]);
  }
}
