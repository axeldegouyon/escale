import { setTimeout as sleep } from 'node:timers/promises';
import { randomInt } from 'node:crypto';
import { EscaleClient, EscaleError } from '@escale/sdk';
import { TestServer } from '../../core/server/test/helpers/server.ts';
import { startCore } from '../test/core-process.ts';

/**
 * Sends the traffic of a busy month to three Core processes that share one database, and fails
 * when more than 0.1% of the requests do. The model answers at once: this measures Escale.
 *
 * A million requests a month are 0.4 requests a second. The default rate is 150 times more, to
 * cover the busiest minutes.
 *   npm run test:load --workspace @escale/examples
 */
const INSTANCES = 3;
const RATE = Number(process.env['LOAD_REQUESTS_PER_SECOND'] ?? 60);
const SECONDS = Number(process.env['LOAD_SECONDS'] ?? 45);
const MAX_ERROR_RATE = 0.001;
/** Requests of one journey below, to turn the rate of requests into one of journeys. */
const REQUESTS_PER_JOURNEY = 9;

const times: number[] = [];
const failures = new Map<string, number>();

/** Counts each request; a stream counts until its last event. */
const countingFetch: typeof fetch = async (input, init) => {
  const start = performance.now();
  const response = await fetch(input, init);
  const [counted, body] = response.body ? response.body.tee() : [null, null];
  void counted?.pipeTo(new WritableStream()).then(
    () => times.push(performance.now() - start),
    () => undefined,
  );
  if (!counted) times.push(performance.now() - start);
  if (response.status >= 500 || response.status === 429) fail(`status ${response.status}`);
  return new Response(body, response);
};

function fail(reason: string): void {
  failures.set(reason, (failures.get(reason) ?? 0) + 1);
}

/** What a person does: read the settings, sign in, chat twice, open a ticket and read it. */
async function journey(urls: readonly string[], number: number): Promise<void> {
  const url = urls[number % urls.length]!;
  const client = new EscaleClient({
    baseUrl: url,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      // Each person has their own address, as behind a reverse proxy
      headers.set(
        'x-forwarded-for',
        `10.${(number >> 16) & 255}.${(number >> 8) & 255}.${number & 255}`,
      );
      return countingFetch(input, { ...init, headers });
    },
  });
  await client.call('getPublicConfig');
  await client.signInCustomer(await environment.hostToken(`customer-${number}`));
  const chat = await client.startChat({ language: 'en' });
  for (const text of ['Hello', 'Can I return a product?']) {
    for await (const event of chat.send(text)) {
      if (event.type === 'error') fail(`answer ${event.code}`);
    }
  }
  const ticket = await client.call('createTicket', {
    body: { category: 'other', subject: 'A question', description: 'Do you deliver to Rome?' },
  });
  await client.call('getTicket', { path: { id: ticket.id } });
  await client.call('listTickets');
  await client.signOut();
}

const percentile = (part: number): number =>
  Math.round(times[Math.floor(times.length * part)] ?? 0);

const environment = await TestServer.start({
  ESCALE_TRUSTED_PROXIES: '1',
  ESCALE_LIMIT_REQUESTS_PER_MINUTE: '300',
  ESCALE_LIMIT_MESSAGES_PER_MINUTE: '20',
});
environment.llm.respond(() => ({ text: 'You can send a product back within 30 days.' }));
await environment.connectLlm();
// The first customer also gives the secret of the host app
await environment.customer('first');
const cores = await Promise.all(
  Array.from({ length: INSTANCES }, () => startCore(environment.environment)),
);
try {
  const urls = cores.map((core) => core.url);
  const total = Math.ceil((RATE * SECONDS) / REQUESTS_PER_JOURNEY);
  const pause = (SECONDS * 1000) / total;
  const running: Promise<void>[] = [];
  // Arrivals do not wait for the answers, so a slow server gets no rest
  for (let number = 0; number < total; number += 1) {
    running.push(
      journey(urls, number).catch((error: unknown) => {
        fail(
          error instanceof EscaleError
            ? `${error.status} ${error.reason ?? error.code}`
            : String(error),
        );
      }),
    );
    await sleep(randomInt(Math.ceil(pause * 2)));
  }
  await Promise.all(running);
} finally {
  await Promise.all(cores.map((core) => core.stop()));
  await environment.stop();
}

times.sort((a, b) => a - b);
const failed = [...failures.values()].reduce((sum, count) => sum + count, 0);
console.log(`${times.length} requests on ${INSTANCES} instances, ${failed} failed`);
console.log(
  `Half within ${percentile(0.5)} ms, 95% within ${percentile(0.95)} ms, 99% within ${percentile(0.99)} ms`,
);
for (const [reason, count] of failures) console.log(`  ${count} × ${reason}`);
if (times.length === 0 || failed / times.length > MAX_ERROR_RATE) process.exitCode = 1;
