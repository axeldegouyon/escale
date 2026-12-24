import type { Attachment } from '../../domain/attachment.ts';
import type { ID } from '../../domain/ids.ts';
import type { AttachmentRepository } from '../../domain/ports/files.ts';
import type { Database } from './database.ts';

export class PgAttachmentRepository implements AttachmentRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async insert(attachment: Attachment): Promise<void> {
    await this.#database.db.insertInto('attachments').values(attachment).execute();
  }

  async find(id: ID): Promise<Attachment | null> {
    const row = await this.#database.db
      .selectFrom('attachments')
      .selectAll()
      .where('id', '=', id)
      .$castTo<Attachment>()
      .executeTakeFirst();
    return row ?? null;
  }

  ofTicket(ticketId: ID): Promise<Attachment[]> {
    return this.#list('ticketId', ticketId);
  }

  ofCustomer(customerId: ID): Promise<Attachment[]> {
    return this.#list('customerId', customerId);
  }

  async attach(
    ids: ID[],
    owner: { customerId: ID } | { staffId: ID },
    ticketId: ID,
    messageId: ID | null,
  ): Promise<number> {
    if (ids.length === 0) return 0;
    let update = this.#database.db
      .updateTable('attachments')
      .set({ ticketId, messageId })
      .where('id', 'in', ids)
      .where('ticketId', 'is', null);
    update =
      'customerId' in owner
        ? update.where('customerId', '=', owner.customerId)
        : update.where('staffId', '=', owner.staffId);
    return Number((await update.executeTakeFirst()).numUpdatedRows);
  }

  async delete(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('attachments').where('id', '=', id).execute();
  }

  #list(column: 'ticketId' | 'customerId', id: ID): Promise<Attachment[]> {
    return this.#database.db
      .selectFrom('attachments')
      .selectAll()
      .where(column, '=', id)
      .orderBy('createdAt')
      .$castTo<Attachment>()
      .execute();
  }
}
