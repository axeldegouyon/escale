import { createHmac } from 'node:crypto';

/** Header that carries the signature of a request Escale sends. */
export const SIGNATURE_HEADER = 'escale-signature';

/**
 * Signs the body of a request to the host app or to a service of the installation.
 * The time is part of what is signed, so an old request cannot be sent again.
 */
export function signBody(secret: string, body: string, time: Date): string {
  const seconds = Math.floor(time.getTime() / 1000);
  const signature = createHmac('sha256', secret).update(`${seconds}.${body}`).digest('hex');
  return `t=${seconds},v1=${signature}`;
}
