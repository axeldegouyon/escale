import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { PasswordHasher } from '../../domain/ports/platform.ts';

const derive = promisify(argon2);
const MEMORY_KIB = 19_456;
const PASSES = 2;
const PARALLELISM = 1;
const MAX_CONCURRENT = 4;

/** Argon2id with the OWASP parameters. Few hashes run at once, so sign-ins cannot fill the memory. */
export class Argon2idHasher implements PasswordHasher {
  #running = 0;
  readonly #waiting: (() => void)[] = [];

  async hash(password: string): Promise<string> {
    const nonce = randomBytes(16);
    const tag = await this.#derive(password, nonce, MEMORY_KIB, PASSES, PARALLELISM);
    const encode = (value: Buffer): string => value.toString('base64').replaceAll('=', '');
    return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${encode(nonce)}$${encode(tag)}`;
  }

  async verify(hash: string, password: string): Promise<boolean> {
    const parts =
      /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(hash);
    if (!parts) return false;
    const [memory, passes, parallelism] = parts.slice(1, 4).map(Number) as [number, number, number];
    const expected = Buffer.from(parts[5]!, 'base64');
    const nonce = Buffer.from(parts[4]!, 'base64');
    const actual = await this.#derive(password, nonce, memory, passes, parallelism);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  async #derive(
    password: string,
    nonce: Buffer,
    memory: number,
    passes: number,
    parallelism: number,
  ): Promise<Buffer> {
    if (this.#running >= MAX_CONCURRENT) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    this.#running += 1;
    try {
      return await derive('argon2id', {
        message: password.normalize('NFKC'),
        nonce,
        parallelism,
        tagLength: 32,
        memory,
        passes,
      });
    } finally {
      this.#running -= 1;
      this.#waiting.shift()?.();
    }
  }
}
