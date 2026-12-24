import { request, type Agent } from 'undici';
import type { WebhookSender } from '../../domain/ports/communication.ts';
import { EgressGuard } from '../connectors/egress-guard.ts';

const TIMEOUT_MS = 10_000;

/** Posts webhooks, to public addresses only unless the operator allows private ones. */
export class HttpWebhookSender implements WebhookSender {
  readonly #guard: EgressGuard;
  readonly #agent: Agent;

  constructor(allowPrivateNetwork: boolean) {
    this.#guard = new EgressGuard(null, allowPrivateNetwork);
    this.#agent = this.#guard.createAgent(TIMEOUT_MS);
  }

  async send(url: string, headers: Record<string, string>, body: string): Promise<number> {
    this.#guard.assertUrl(new URL(url));
    const response = await request(url, {
      method: 'POST',
      headers,
      body,
      dispatcher: this.#agent,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // The answer means nothing here: it is dropped without being kept in memory
    await response.body.dump({ limit: 16 * 1024 });
    return response.statusCode;
  }

  async close(): Promise<void> {
    await this.#agent.close();
  }
}
