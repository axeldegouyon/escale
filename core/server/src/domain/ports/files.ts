import type { Attachment } from '../attachment.ts';
import type { ID } from '../ids.ts';

/** Where the bytes of the files are kept. */
export interface FileStorage {
  put(key: string, data: Buffer): Promise<void>;
  /** @returns `null` when there is no such file. */
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

/** Files encrypted before they reach the storage, each with its own key. */
export interface EncryptedFileStorage {
  /** @param context what the sealed key belongs to; reading needs the same one. */
  store(key: string, data: Buffer, context: string): Promise<Buffer>;
  read(key: string, sealedKey: Buffer, context: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

export interface MalwareScanner {
  /** @throws Error when the scan could not be done. */
  isClean(data: Buffer): Promise<boolean>;
}

export interface AttachmentRepository {
  insert(attachment: Attachment): Promise<void>;
  find(id: ID): Promise<Attachment | null>;
  ofTicket(ticketId: ID): Promise<Attachment[]>;
  ofCustomer(customerId: ID): Promise<Attachment[]>;
  /** Attaches free files of one author to a message. @returns the number of files attached. */
  attach(
    ids: ID[],
    owner: { customerId: ID } | { staffId: ID },
    ticketId: ID,
    messageId: ID | null,
  ): Promise<number>;
  delete(id: ID): Promise<void>;
}
