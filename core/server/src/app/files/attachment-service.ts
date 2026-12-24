import { createHash } from 'node:crypto';
import {
  ACCEPTED_EXTENSIONS,
  mediaTypeOf,
  safeFileName,
  type Attachment,
} from '../../domain/attachment.ts';
import { DomainError, forbidden, invalid, notFound, unavailable } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type { Job } from '../../domain/job.ts';
import type {
  AttachmentRepository,
  EncryptedFileStorage,
  MalwareScanner,
} from '../../domain/ports/files.ts';
import type {
  Clock,
  JobQueue,
  Logger,
  SecretBox,
  UnitOfWork,
} from '../../domain/ports/platform.ts';
import type { TicketRepository } from '../../domain/ports/tickets.ts';
import type { Principal } from '../../domain/principal.ts';
import type { SettingsReader } from '../admin/settings-reader.ts';
import type { JobHandler } from '../jobs/job-runner.ts';

const ORPHAN_HOURS = 24;
const LINK_CONTEXT = 'attachment-link';

export interface AttachmentOptions {
  /** Minutes a download link stays valid. */
  linkMinutes: number;
}

interface Dependencies {
  attachments: AttachmentRepository;
  tickets: TicketRepository;
  storage: EncryptedFileStorage;
  /** Without a scanner, files are kept and marked as not scanned. */
  scanner: MalwareScanner | null;
  settings: SettingsReader;
  box: SecretBox;
  jobs: JobQueue;
  tx: UnitOfWork;
  clock: Clock;
  logger: Logger;
}

/** Receives files, checks them, and gives them back to those who may read them. */
export class AttachmentService implements JobHandler {
  readonly #deps: Dependencies;
  readonly #options: AttachmentOptions;

  constructor(dependencies: Dependencies, options: AttachmentOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  /** The largest file accepted, in bytes. */
  async maxBytes(): Promise<number> {
    return (await this.#deps.settings.current()).attachmentMaxBytes;
  }

  /**
   * Checks, scans, encrypts and keeps a file. It is deleted after a day unless a ticket uses it.
   * @throws DomainError when the file is too large, of a wrong type or infected.
   */
  async upload(principal: Principal, name: string, data: Buffer): Promise<Attachment> {
    if (principal.kind !== 'customer' && principal.kind !== 'staff') throw forbidden();
    const { attachments, storage, scanner, jobs, tx, clock, logger } = this.#deps;
    const maxBytes = await this.maxBytes();
    if (data.length > maxBytes) {
      throw new DomainError('too_large', `The file is over ${Math.floor(maxBytes / 1024)} KB`, {
        fields: { file: 'The file is too large' },
      });
    }
    const fileName = safeFileName(name);
    const mediaType = mediaTypeOf(fileName, data);
    if (!mediaType) {
      throw invalid('file', `The file must be a valid ${ACCEPTED_EXTENSIONS.join(', ')} file`);
    }
    if (scanner) {
      const clean = await scanner.isClean(data).catch((error: unknown) => {
        logger.error('malware scan failed', { reason: (error as Error).message });
        // Without its result, the file must not go further
        throw unavailable('The file could not be checked: try again later');
      });
      if (!clean) throw invalid('file', 'The file was refused by the malware scan');
    }
    const id = newId();
    const now = clock.now();
    const storageKey = `attachments/${id}`;
    const keyEncrypted = await storage.store(storageKey, data, keyContext(id));
    const attachment: Attachment = {
      id,
      ticketId: null,
      messageId: null,
      customerId: principal.kind === 'customer' ? principal.id : null,
      staffId: principal.kind === 'staff' ? principal.id : null,
      fileName,
      mediaType,
      sizeBytes: data.length,
      sha256: createHash('sha256').update(data).digest(),
      storageKey,
      keyEncrypted,
      scanStatus: scanner ? 'clean' : 'not_scanned',
      createdAt: now,
    };
    await tx.withinTx(async () => {
      await attachments.insert(attachment);
      await jobs.enqueue({
        kind: 'attachment.expire',
        payload: { attachmentId: id },
        runAt: new Date(now.getTime() + ORPHAN_HOURS * 3_600_000),
      });
    });
    return attachment;
  }

  /**
   * Attaches files their author has just sent to a message.
   * @throws DomainError when one of them is not theirs or is already used.
   */
  async attach(
    owner: { customerId: ID } | { staffId: ID },
    ids: ID[],
    ticketId: ID,
    messageId: ID | null,
  ): Promise<void> {
    const wanted = [...new Set(ids)];
    const count = await this.#deps.attachments.attach(wanted, owner, ticketId, messageId);
    if (count !== wanted.length) throw invalid('attachmentIds', 'A file was not found');
  }

  /** Lists the files of a ticket that a reader may see. */
  async ofTicket(
    ticketId: ID,
    visibleMessages: ReadonlySet<ID>,
    all: boolean,
  ): Promise<Attachment[]> {
    const files = await this.#deps.attachments.ofTicket(ticketId);
    return files.filter(
      (file) =>
        all || file.customerId !== null || (file.messageId && visibleMessages.has(file.messageId)),
    );
  }

  /**
   * Gives a file of the requester.
   * @throws DomainError when it does not exist or is not theirs to read.
   */
  async find(principal: Principal, id: ID): Promise<Attachment> {
    const { attachments, tickets } = this.#deps;
    const attachment = await attachments.find(id);
    if (!attachment) throw notFound('File');
    if (principal.kind === 'staff') return attachment;
    if (principal.kind === 'customer') {
      if (attachment.customerId === principal.id) return attachment;
      const ticket = attachment.ticketId ? await tickets.find(attachment.ticketId) : null;
      if (ticket?.customerId === principal.id && attachment.messageId) {
        const message = await tickets.findMessage(attachment.messageId);
        if (message?.visibility === 'public') return attachment;
      }
    }
    throw notFound('File');
  }

  /** Creates a link that opens a file for a few minutes, for those who may read it. */
  async createLink(principal: Principal, id: ID): Promise<{ token: string; expiresAt: Date }> {
    await this.find(principal, id);
    const expiresAt = new Date(
      this.#deps.clock.now().getTime() + this.#options.linkMinutes * 60_000,
    );
    const content = JSON.stringify({ id, until: expiresAt.getTime() });
    return { token: this.#deps.box.seal(content, LINK_CONTEXT).toString('base64url'), expiresAt };
  }

  /** Opens a link. @throws DomainError when it is over or was altered. */
  async openLink(token: string): Promise<{ attachment: Attachment; data: Buffer }> {
    let link: { id: ID; until: number };
    try {
      const opened = this.#deps.box.open(Buffer.from(token, 'base64url'), LINK_CONTEXT);
      link = JSON.parse(opened.toString()) as typeof link;
    } catch {
      throw notFound('File');
    }
    if (link.until <= this.#deps.clock.now().getTime()) throw notFound('File');
    const attachment = await this.#deps.attachments.find(link.id);
    if (!attachment) throw notFound('File');
    return { attachment, data: await this.read(attachment) };
  }

  /** Reads and decrypts the content of a file. */
  async read(attachment: Attachment): Promise<Buffer> {
    const { storageKey, keyEncrypted, id } = attachment;
    const data = await this.#deps.storage.read(storageKey, keyEncrypted, keyContext(id));
    if (!data) throw notFound('File');
    return data;
  }

  /** Deletes a file, its content first, so nothing is left without an owner. */
  async delete(attachment: Attachment): Promise<void> {
    await this.#deps.storage.delete(attachment.storageKey);
    await this.#deps.attachments.delete(attachment.id);
  }

  /** Deletes a file that no ticket has used after a day. */
  async handle(job: Job): Promise<void> {
    const attachment = await this.#deps.attachments.find(job.payload['attachmentId'] as ID);
    if (attachment && attachment.ticketId === null) await this.delete(attachment);
  }
}

/** Context the key of a file is sealed with. */
function keyContext(id: ID): string {
  return `attachments.key_encrypted:${id}`;
}
