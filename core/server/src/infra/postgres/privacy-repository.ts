import { sql } from 'kysely';
import type { ID } from '../../domain/ids.ts';
import type {
  CustomerData,
  PrivacyRepository,
  PrivacyRequest,
  RetentionRepository,
} from '../../domain/ports/privacy.ts';
import type { Database } from './database.ts';

type Rows = Record<string, unknown>[];

export class PgPrivacyRepository implements PrivacyRepository, RetentionRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async insert(request: PrivacyRequest): Promise<void> {
    await this.#database.db.insertInto('privacyRequests').values(request).execute();
  }

  async find(id: ID): Promise<PrivacyRequest | null> {
    const row = await this.#database.db
      .selectFrom('privacyRequests')
      .selectAll()
      .where('id', '=', id)
      .$castTo<PrivacyRequest>()
      .executeTakeFirst();
    return row ?? null;
  }

  async update(id: ID, changes: Partial<PrivacyRequest>): Promise<void> {
    await this.#database.db
      .updateTable('privacyRequests')
      .set(changes)
      .where('id', '=', id)
      .execute();
  }

  expired(now: Date): Promise<PrivacyRequest[]> {
    return this.#database.db
      .selectFrom('privacyRequests')
      .selectAll()
      .where('archiveStorageKey', 'is not', null)
      .where('archiveExpiresAt', '<=', now)
      .$castTo<PrivacyRequest>()
      .execute();
  }

  async dataOf(customerId: ID): Promise<CustomerData | null> {
    const { db } = this.#database;
    const customer = await db
      .selectFrom('customers')
      .selectAll()
      .where('id', '=', customerId)
      .executeTakeFirst();
    if (!customer) return null;
    const read = async (query: ReturnType<typeof sql<Record<string, unknown>>>): Promise<Rows> =>
      (await query.execute(db)).rows;
    const tickets = await read(sql`
      SELECT t.id, t.number, c.key AS category, t.status, t.subject, t.summary, t.language,
        t.channel, t.created_at, t.solved_at, t.closed_at
      FROM tickets t JOIN ticket_categories c ON c.id = t.category_id
      WHERE t.customer_id = ${customerId} ORDER BY t.id`);
    const own = sql`(SELECT id FROM tickets WHERE customer_id = ${customerId})`;
    return {
      customer,
      tickets,
      messages: await read(sql`
        SELECT id, ticket_id, author_kind, visibility, origin, body, created_at
        FROM ticket_messages WHERE ticket_id IN ${own} ORDER BY id`),
      ticketEvents: await read(sql`
        SELECT ticket_id, kind, actor_kind, data, created_at
        FROM ticket_events WHERE ticket_id IN ${own} ORDER BY id`),
      actions: await read(sql`
        SELECT a.id, t.name AS tool, a.status, a.ticket_id, a.created_at, a.confirmed_at,
          a.approved_at, a.executed_at, a.rejected_reason
        FROM pending_actions a JOIN tool_versions v ON v.id = a.tool_version_id
          JOIN tools t ON t.id = v.tool_id
        WHERE a.customer_id = ${customerId} ORDER BY a.id`),
      toolCalls: await read(sql`
        SELECT t.name AS tool, c.outcome, c.arguments_redacted AS arguments, c.created_at
        FROM tool_calls c JOIN tool_versions v ON v.id = c.tool_version_id
          JOIN tools t ON t.id = v.tool_id
        WHERE c.principal_kind = 'customer' AND c.principal_id = ${customerId} ORDER BY c.id`),
      files: await read(sql`
        SELECT id, ticket_id, file_name, media_type, size_bytes, created_at
        FROM attachments WHERE customer_id = ${customerId} OR ticket_id IN ${own} ORDER BY id`),
      ratings: await read(sql`
        SELECT ticket_id, message_id, helpful, comment, created_at
        FROM ratings WHERE customer_id = ${customerId} ORDER BY id`),
      emails: await read(sql`
        SELECT id, kind, status, ticket_id, created_at, sent_at
        FROM email_messages WHERE recipient_customer_id = ${customerId} ORDER BY id`),
    };
  }

  async erase(customerId: ID, now: Date): Promise<void> {
    await this.#database.withinTx(async () => {
      const { db } = this.#database;
      const own = sql`(SELECT id FROM tickets WHERE customer_id = ${customerId})`;
      for (const table of ['ticket_messages', 'agent_runs', 'email_messages', 'attachments']) {
        await sql`DELETE FROM ${sql.table(table)} WHERE ticket_id IN ${own}`.execute(db);
      }
      // The kind and the date of an event stay for the statistics; its data can name something
      await sql`UPDATE ticket_events SET data = '{}' WHERE ticket_id IN ${own}`.execute(db);
      await sql`
        UPDATE tickets SET customer_id = NULL, subject = NULL, summary = NULL,
          handover_reason = NULL, waiting_since = NULL, erased_at = ${now}, updated_at = ${now},
          status = 'closed', closed_at = coalesce(closed_at, ${now})
        WHERE customer_id = ${customerId}`.execute(db);
      await sql`DELETE FROM attachments WHERE customer_id = ${customerId}`.execute(db);
      // Sessions, ratings, pending actions and the email log go with the customer
      await db.deleteFrom('customers').where('id', '=', customerId).execute();
    });
  }

  async ticketsOverBefore(date: Date, limit: number): Promise<ID[]> {
    const rows = await this.#database.db
      .selectFrom('tickets')
      .select('id')
      // A merged ticket is closed without having been solved
      .where(sql<boolean>`coalesce(solved_at, closed_at) < ${date}`)
      .where('status', 'in', ['solved', 'closed'])
      .orderBy(sql`coalesce(solved_at, closed_at)`)
      .limit(limit)
      .execute();
    return rows.map((row) => row.id);
  }

  async deleteOld({ before, now }: { before: Date; now: Date }): Promise<Record<string, number>> {
    const { db } = this.#database;
    const counts: Record<string, number> = {};
    const remove = async (name: string, query: ReturnType<typeof sql<unknown>>): Promise<void> => {
      counts[name] = Number((await query.execute(db)).numAffectedRows ?? 0);
    };
    await remove('agentRuns', sql`DELETE FROM agent_runs WHERE finished_at < ${before}`);
    await remove(
      'pendingActions',
      sql`DELETE FROM pending_actions WHERE created_at < ${before}
        AND status IN ('executed', 'rejected', 'expired', 'failed')`,
    );
    await remove(
      'jobs',
      sql`DELETE FROM jobs WHERE status IN ('done', 'failed') AND updated_at < ${before}`,
    );
    await remove(
      'webhookDeliveries',
      sql`DELETE FROM webhook_deliveries WHERE status <> 'queued' AND created_at < ${before}`,
    );
    await remove(
      'simulationResults',
      sql`DELETE FROM simulation_results WHERE created_at < ${before}`,
    );
    await remove('sessions', sql`DELETE FROM sessions WHERE expires_at < ${now}`);
    await remove('oneTimeTokens', sql`DELETE FROM one_time_tokens WHERE expires_at < ${now}`);
    // A visitor's message that could not be emailed must not stay for ever either
    await remove('contactRequests', sql`DELETE FROM contact_requests WHERE created_at < ${before}`);
    return counts;
  }
}
