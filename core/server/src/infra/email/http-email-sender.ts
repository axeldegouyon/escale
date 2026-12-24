import type { EmailSender, OutgoingEmail } from '../../domain/ports/communication.ts';
import type { Clock } from '../../domain/ports/platform.ts';
import { SIGNATURE_HEADER, signBody } from '../../domain/signature.ts';

const TIMEOUT_MS = 15_000;
const MAX_ID_CHARS = 200;

export interface HttpEmailOptions {
  url: string;
  secret: string;
}

/**
 * Hands the emails to a service of the installation, which sends them its own way.
 * The request is signed like a webhook, so the service can refuse anyone else.
 */
export class HttpEmailSender implements EmailSender {
  readonly #options: HttpEmailOptions;
  readonly #clock: Clock;

  constructor(options: HttpEmailOptions, clock: Clock) {
    this.#options = options;
    this.#clock = clock;
  }

  async send(email: OutgoingEmail): Promise<string> {
    const { url, secret } = this.#options;
    const body = JSON.stringify(email);
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': email.id,
        [SIGNATURE_HEADER]: signBody(secret, body, this.#clock.now()),
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // A redirection could carry the email to another place than the one of the configuration
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`The email service answered ${response.status}`);
    }
    const answer: unknown = await response.json().catch(() => null);
    const id = (answer as { id?: unknown } | null)?.id;
    return typeof id === 'string' && id !== '' ? id.slice(0, MAX_ID_CHARS) : email.id;
  }
}
