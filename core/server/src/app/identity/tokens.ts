import { createHash, randomBytes } from 'node:crypto';

/** Creates an unguessable token. */
export function randomToken(prefix = ''): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

/** Hashes a random token for storage. It has 256 bits of entropy, so a fast hash is enough. */
export function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}
