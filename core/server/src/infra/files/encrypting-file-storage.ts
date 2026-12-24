import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { EncryptedFileStorage, FileStorage } from '../../domain/ports/files.ts';
import type { SecretBox } from '../../domain/ports/platform.ts';

const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Encrypts each file with a key of its own (AES-256-GCM), itself sealed with the master key.
 * A new master key then seals the keys again, never the files.
 */
export class EncryptingFileStorage implements EncryptedFileStorage {
  readonly #inner: FileStorage;
  readonly #box: SecretBox;

  constructor(inner: FileStorage, box: SecretBox) {
    this.#inner = inner;
    this.#box = box;
  }

  async store(key: string, data: Buffer, context: string): Promise<Buffer> {
    const fileKey = randomBytes(32);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', fileKey, iv);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    await this.#inner.put(key, Buffer.concat([iv, cipher.getAuthTag(), encrypted]));
    return this.#box.seal(fileKey, context);
  }

  async read(key: string, sealedKey: Buffer, context: string): Promise<Buffer | null> {
    const stored = await this.#inner.get(key);
    if (!stored) return null;
    const fileKey = this.#box.open(sealedKey, context);
    const decipher = createDecipheriv('aes-256-gcm', fileKey, stored.subarray(0, IV_BYTES), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(stored.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([
      decipher.update(stored.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]);
  }

  delete(key: string): Promise<void> {
    return this.#inner.delete(key);
  }
}
