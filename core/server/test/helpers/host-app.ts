import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

interface HostRequest {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown> | null;
  /** The body as it was received, to check a signature. */
  raw: string;
}
interface HostAnswer {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  raw?: string;
  /** Never answers, as an app that hangs. */
  hang?: boolean;
}
type Handler = (request: HostRequest) => HostAnswer;

/** The app of the company that uses Escale: a small store with orders. */
export class HostApp {
  readonly requests: HostRequest[] = [];
  readonly #handlers = new Map<string, Handler>();
  url = '';
  readonly #server = createServer((request, response) => {
    this.#serve(request, response).catch((error: unknown) => {
      response.writeHead(500).end(String(error));
    });
  });

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  /** Answers the requests to a method and the start of a path. */
  on(route: string, handler: Handler): void {
    this.#handlers.set(route, handler);
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const received: HostRequest = {
      method: request.method!,
      url: request.url!,
      headers: request.headers,
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
      raw,
    };
    this.requests.push(received);
    const route = `${received.method} ${received.url}`;
    const found = [...this.#handlers].find(([start]) => route.startsWith(start));
    const answer = found?.[1](received) ?? { status: 404, json: { error: 'unknown' } };
    if (answer.hang) return;
    response.writeHead(answer.status ?? 200, {
      'content-type': 'application/json',
      ...answer.headers,
    });
    response.end(answer.raw ?? JSON.stringify(answer.json ?? {}));
  }
}
