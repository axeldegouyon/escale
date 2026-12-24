import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import type { SecretBox } from '../../domain/ports/platform.ts';

const VERSION = 1;
const HEADER = 5;
const NONCE = 12;
const TAG = 16;

/** Derives an independent key for one use from the master key. */
export function deriveKey(masterKey: Buffer, use: string): Buffer {
  return Buffer.from(hkdfSync('sha256', masterKey, 'escale', use, 32));
}

interface Keys {
  id: Buffer;
  seal: Buffer;
}

/** Derives the sealing key of a master key, with an ID that says which key sealed a value. */
function keysOf(masterKey: Buffer): Keys {
  const seal = deriveKey(masterKey, 'seal');
  return { seal, id: createHash('sha256').update(seal).digest().subarray(0, 4) };
}

/**
 * AES-256-GCM with keys derived from the master key.
 * Layout: version (1), key ID (4), nonce (12), tag (16), ciphertext.
 */
export class AesGcmSecretBox implements SecretBox {
  readonly #current: Keys;
  readonly #previous: Keys | null;
  readonly #hashKey: Buffer;

  constructor(masterKey: Buffer, previousMasterKey: Buffer | null = null) {
    this.#current = keysOf(masterKey);
    this.#previous = previousMasterKey ? keysOf(previousMasterKey) : null;
    this.#hashKey = deriveKey(masterKey, 'hash');
  }

  seal(plain: Buffer | string, context: string): Buffer {
    const nonce = randomBytes(NONCE);
    const cipher = createCipheriv('aes-256-gcm', this.#current.seal, nonce);
    cipher.setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([
      Buffer.from([VERSION]),
      this.#current.id,
      nonce,
      cipher.getAuthTag(),
      body,
    ]);
  }

  open(sealed: Buffer, context: string): Buffer {
    if (sealed.length < HEADER + NONCE + TAG || sealed[0] !== VERSION) {
      throw new Error('Not a sealed value');
    }
    const id = sealed.subarray(1, HEADER);
    const keys = [this.#current, this.#previous].find((candidate) => candidate?.id.equals(id));
    if (!keys) throw new Error('Sealed with an unknown key');
    const nonce = sealed.subarray(HEADER, HEADER + NONCE);
    const decipher = createDecipheriv('aes-256-gcm', keys.seal, nonce, { authTagLength: TAG });
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(sealed.subarray(HEADER + NONCE, HEADER + NONCE + TAG));
    return Buffer.concat([
      decipher.update(sealed.subarray(HEADER + NONCE + TAG)),
      decipher.final(),
    ]);
  }

  hash(value: Buffer | string, context: string): Buffer {
    return createHmac('sha256', this.#hashKey).update(`${context}\0`).update(value).digest();
  }

  /** Tells whether a value still uses the previous master key. */
  isOutdated(sealed: Buffer): boolean {
    return !sealed.subarray(1, HEADER).equals(this.#current.id);
  }
}
