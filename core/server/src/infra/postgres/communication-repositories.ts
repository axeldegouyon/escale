import { sql } from 'kysely';
import type { ID } from '../../domain/ids.ts';
import { decodeCursor, toPage, type Page, type PageRequest } from '../../domain/page.ts';
import type {
  ContactRequest,
  EmailMessage,
  EmailRepository,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookRepository,
} from '../../domain/ports/communication.ts';
import { jsonb, type Database } from './database.ts';

export class PgEmailRepository implements EmailRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async insert(email: EmailMessage): Promise<void> {
    await this.#database.db.insertInto('emailMessages').values(email).execute();
  }

  async find(id: ID): Promise<EmailMessage | null> {
    const row = await this.#database.db
      .selectFrom('emailMessages')
      .selectAll()
      .where('id', '=', id)
      .$castTo<EmailMessage>()
      .executeTakeFirst();
    return row ?? null;
  }

  async update(id: ID, changes: Partial<EmailMessage>): Promise<void> {
    await this.#database.db
      .updateTable('emailMessages')
      .set(changes)
      .where('id', '=', id)
      .execute();
  }

  async list(
    filter: { status?: EmailMessage['status'] | undefined; ticketId?: ID | undefined },
    page: PageRequest,
  ): Promise<Page<EmailMessage>> {
    let select = this.#database.db.selectFrom('emailMessages').selectAll();
    if (filter.status) select = select.where('status', '=', filter.status);
    if (filter.ticketId) select = select.where('ticketId', '=', filter.ticketId);
    if (page.cursor) select = select.where('id', '<', decodeCursor(page.cursor, 1)[0]!);
    const rows = await select
      .orderBy('id', 'desc')
      .limit(page.limit + 1)
      .$castTo<EmailMessage>()
      .execute();
    return toPage(rows, page.limit, (row) => [row.id]);
  }

  async countFromTool(to: { customerId: ID } | { staffId: ID }, since: Date): Promise<number> {
    const select = this.#database.db
      .selectFrom('emailMessages')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('kind', '=', 'tool')
      .where('createdAt', '>', since);
    const { count } = await (
      'customerId' in to
        ? select.where('recipientCustomerId', '=', to.customerId)
        : select.where('recipientStaffId', '=', to.staffId)
    ).executeTakeFirstOrThrow();
    return count;
  }

  async insertContact(contact: ContactRequest): Promise<void> {
    await this.#database.db.insertInto('contactRequests').values(contact).execute();
  }

  async findContact(id: ID): Promise<ContactRequest | null> {
    const row = await this.#database.db
      .selectFrom('contactRequests')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async deleteDeliveredContact(id: ID): Promise<void> {
    await sql`DELETE FROM contact_requests c WHERE id = ${id} AND NOT EXISTS (
      SELECT 1 FROM email_messages WHERE contact_request_id = c.id AND status = 'queued'
    )`.execute(this.#database.db);
  }

  async countContacts(email: string, since: Date): Promise<number> {
    const { count } = await this.#database.db
      .selectFrom('contactRequests')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('email', '=', email)
      .where('createdAt', '>', since)
      .executeTakeFirstOrThrow();
    return count;
  }
}

export class PgWebhookRepository implements WebhookRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  endpoints(): Promise<WebhookEndpoint[]> {
    return this.#database.db
      .selectFrom('webhookEndpoints')
      .select(['id', 'url', 'secretEncrypted', 'events', 'active', 'createdAt', 'updatedAt'])
      .orderBy('id')
      .execute();
  }

  async findEndpoint(id: ID): Promise<WebhookEndpoint | null> {
    return (await this.endpoints()).find((endpoint) => endpoint.id === id) ?? null;
  }

  async insertEndpoint(endpoint: WebhookEndpoint, staffId: ID | null): Promise<void> {
    await this.#database.db
      .insertInto('webhookEndpoints')
      .values({ ...endpoint, createdBy: staffId })
      .execute();
  }

  async updateEndpoint(id: ID, changes: Partial<WebhookEndpoint>, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('webhookEndpoints')
      .set({ ...changes, updatedAt: now })
      .where('id', '=', id)
      .execute();
  }

  async deleteEndpoint(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('webhookEndpoints').where('id', '=', id).execute();
  }

  async insertDelivery(delivery: WebhookDelivery): Promise<void> {
    await this.#database.db
      .insertInto('webhookDeliveries')
      .values({ ...delivery, payload: jsonb(delivery.payload) })
      .execute();
  }

  async findDelivery(id: ID): Promise<WebhookDelivery | null> {
    const row = await this.#database.db
      .selectFrom('webhookDeliveries')
      .selectAll()
      .where('id', '=', id)
      .$castTo<WebhookDelivery>()
      .executeTakeFirst();
    return row ?? null;
  }

  async updateDelivery(id: ID, changes: Partial<WebhookDelivery>): Promise<void> {
    const { payload: _payload, ...values } = changes;
    await this.#database.db
      .updateTable('webhookDeliveries')
      .set(values)
      .where('id', '=', id)
      .execute();
  }

  async deliveries(endpointId: ID, page: PageRequest): Promise<Page<WebhookDelivery>> {
    let select = this.#database.db
      .selectFrom('webhookDeliveries')
      .selectAll()
      .where('endpointId', '=', endpointId);
    if (page.cursor) select = select.where('id', '<', decodeCursor(page.cursor, 1)[0]!);
    const rows = await select
      .orderBy('id', 'desc')
      .limit(page.limit + 1)
      .$castTo<WebhookDelivery>()
      .execute();
    return toPage(rows, page.limit, (row) => [row.id]);
  }
}
