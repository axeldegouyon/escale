import { request, type Agent, type Dispatcher } from 'undici';
import type { Logger, SecretBox } from '../../domain/ports/platform.ts';
import {
  ConnectorError,
  type ConnectorCall,
  type ConnectorRepository,
  type ConnectorResult,
  type PrincipalAssertions,
  type ToolConnector,
  type ToolConnectorConfig,
} from '../../domain/ports/tools.ts';
import type { MappedValue, RequestMapping } from '../../domain/tool.ts';
import { EgressError, EgressGuard } from './egress-guard.ts';

const MAX_RESPONSE_BYTES = 1024 * 1024;

/** Reads a mapped value from the arguments; an absent argument gives `undefined`. */
function resolve(value: MappedValue, args: Record<string, unknown>): unknown {
  if ('const' in value) return value.const;
  if ('arg' in value) return Object.hasOwn(args, value.arg) ? args[value.arg] : undefined;
  const entries = Object.entries(value.object)
    .map(([name, item]) => [name, resolve(item, args)] as const)
    .filter(([, item]) => item !== undefined);
  return Object.fromEntries(entries);
}

/**
 * Builds the URL and the body of a request from the declared mapping.
 * @throws ConnectorError when an argument of the path is missing or would leave the path.
 */
export function buildRequest(
  baseUrl: string,
  mapping: RequestMapping,
  args: Record<string, unknown>,
): { url: URL; body: string | null } {
  const path = mapping.path.replaceAll(/\{([a-zA-Z0-9_]+)\}/g, (_mark, name: string) => {
    const value = args[name];
    const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
    // "." and ".." survive the encoding and would change the path
    if (text === '' || text === '.' || text === '..') {
      throw new ConnectorError('rejected', `"${name}" is not usable`);
    }
    return encodeURIComponent(text);
  });
  const base = new URL(baseUrl);
  const url = new URL(
    `${base.origin}${base.pathname.replace(/\/$/, '')}/${path.replace(/^\//, '')}`,
  );
  for (const [name, mapped] of Object.entries(mapping.query ?? {})) {
    const value = resolve(mapped, args);
    if (value === undefined || value === null) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      url.searchParams.append(name, String(item));
    }
  }
  return { url, body: mapping.body ? JSON.stringify(resolve(mapping.body, args)) : null };
}

/** Hides the credential and the assertion, which would let a reader call the host app. */
function maskHeaders(
  headers: Record<string, string>,
  connector: ToolConnectorConfig,
): Record<string, string> {
  const secret = new Set(['escale-assertion', credentialHeader(connector)]);
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name, secret.has(name) ? '••••' : value]),
  );
}

function credentialHeader(connector: ToolConnectorConfig): string {
  return (connector.credentialHeader ?? 'authorization').toLowerCase();
}

/** Calls the host app's HTTP API with a request built from the arguments. */
export class HttpConnector implements ToolConnector {
  readonly #connectors: ConnectorRepository;
  readonly #assertions: PrincipalAssertions;
  readonly #box: SecretBox;
  readonly #logger: Logger;
  readonly #agents = new Map<string, { version: number; guard: EgressGuard; agent: Agent }>();

  constructor(
    connectors: ConnectorRepository,
    assertions: PrincipalAssertions,
    box: SecretBox,
    logger: Logger,
  ) {
    this.#connectors = connectors;
    this.#assertions = assertions;
    this.#box = box;
    this.#logger = logger;
  }

  async invoke(call: ConnectorCall): Promise<ConnectorResult> {
    const { definition } = call;
    const connector = await this.#connectors.find(definition.connectorId!);
    if (!connector?.active || !connector.baseUrl || !definition.requestMapping) {
      throw new ConnectorError('unavailable', 'The tool is unavailable');
    }
    const { url, body } = buildRequest(connector.baseUrl, definition.requestMapping, call.args);
    const { guard, agent } = this.#agent(connector);
    const signal = AbortSignal.timeout(connector.timeoutMs);
    try {
      guard.assertUrl(url);
      const { method } = definition.requestMapping;
      const headers = await this.#headers(connector, call, body !== null);
      call.trace?.({ method, url: url.href, headers: maskHeaders(headers, connector), body });
      const response = await request(url, {
        method,
        headers,
        body,
        dispatcher: agent,
        signal,
      });
      return await this.#read(response);
    } catch (error) {
      if (error instanceof ConnectorError) throw error;
      const blocked = error instanceof EgressError || (error as Error).cause instanceof EgressError;
      this.#logger.warn(blocked ? 'security: request blocked' : 'host app unavailable', {
        tool: definition.name,
        connectorId: connector.id,
        reason: signal.aborted ? 'timeout' : (error as Error).message.slice(0, 200),
      });
      throw new ConnectorError('unavailable', 'The tool is unavailable', null, error);
    }
  }

  /** Closes the kept connections. */
  async close(): Promise<void> {
    await Promise.all([...this.#agents.values()].map(({ agent }) => agent.close()));
  }

  async #headers(
    connector: ToolConnectorConfig,
    call: ConnectorCall,
    hasBody: boolean,
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': 'Escale',
      'escale-assertion': await this.#assertions.sign(
        call.principal,
        call.definition.name,
        connector,
        call.conversation?.id ?? null,
      ),
    };
    if (hasBody) headers['content-type'] = 'application/json';
    if (call.idempotencyKey) headers['idempotency-key'] = call.idempotencyKey;
    if (connector.credentialEncrypted) {
      const context = `tool_connectors.credential_encrypted:${connector.id}`;
      const credential = this.#box.open(connector.credentialEncrypted, context).toString();
      headers[credentialHeader(connector)] = credential;
    }
    return headers;
  }

  async #read(response: Dispatcher.ResponseData): Promise<ConnectorResult> {
    const status = response.statusCode;
    if (status >= 300 && status < 400) {
      await response.body.dump();
      throw new ConnectorError('unavailable', 'The tool is unavailable', status);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) {
        response.body.destroy();
        throw new ConnectorError(
          'unavailable',
          'The answer of the application is too large',
          status,
        );
      }
      chunks.push(chunk);
    }
    if (status === 404) throw new ConnectorError('not_found', 'Not found', status);
    if (status === 409 || status === 422 || status === 400) {
      throw new ConnectorError('rejected', 'The application refused the request', status);
    }
    if (status >= 400) throw new ConnectorError('unavailable', 'The tool is unavailable', status);
    const text = Buffer.concat(chunks).toString('utf8');
    try {
      return { data: text === '' ? null : JSON.parse(text), status, untrusted: true };
    } catch {
      throw new ConnectorError('unavailable', 'The answer of the application is not JSON', status);
    }
  }

  #agent(connector: ToolConnectorConfig): { guard: EgressGuard; agent: Agent } {
    const version = connector.updatedAt.getTime();
    const known = this.#agents.get(connector.id);
    if (known?.version === version) return known;
    void known?.agent.close();
    const guard = new EgressGuard(connector.allowedHosts, connector.allowPrivateNetwork);
    const entry = { version, guard, agent: guard.createAgent(connector.timeoutMs) };
    this.#agents.set(connector.id, entry);
    return entry;
  }
}
