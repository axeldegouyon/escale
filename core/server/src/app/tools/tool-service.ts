import { randomBytes } from 'node:crypto';
import { conflict, DomainError, invalid, notFound } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import { canonicalJson } from '../../domain/json.ts';
import { schemaProperties } from '../../domain/tool.ts';
import type { Clock, SecretBox, UnitOfWork } from '../../domain/ports/platform.ts';
import type {
  ConnectorRepository,
  DataPolicyRepository,
  ToolConnectorConfig,
  ToolRepository,
} from '../../domain/ports/tools.ts';
import {
  publicationProblems,
  type Tool,
  type ToolDefinition,
  type ToolKind,
  type ToolSpec,
} from '../../domain/tool.ts';
import { diffOf, type AuditActor, type AuditService } from './audit-service.ts';
import type { JsonSchemas } from './json-schemas.ts';

export interface ConnectorInput {
  name: string;
  baseUrl?: string | null | undefined;
  allowPrivateNetwork?: boolean | undefined;
  /** Write-only: `undefined` keeps the stored value and `null` deletes it. */
  credential?: string | null | undefined;
  credentialHeader?: string | null | undefined;
  readDatabaseUrl?: string | null | undefined;
  writeDatabaseUrl?: string | null | undefined;
  timeoutMs?: number | undefined;
  active?: boolean | undefined;
}

/** Sealed secrets; an `undefined` value means "keep the stored one". */
type SealedSecrets = Pick<
  ToolConnectorConfig,
  'credentialEncrypted' | 'readDatabaseUrlEncrypted' | 'writeDatabaseUrlEncrypted'
>;

interface Dependencies {
  tools: ToolRepository;
  connectors: ConnectorRepository;
  policies: DataPolicyRepository;
  schemas: JsonSchemas;
  /** Says why a saved query is refused, or `null`. */
  queryProblem: (sql: string) => string | null;
  box: SecretBox;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
}

/** Defines the tools and the connections to the host app. Versions are never changed, only added. */
export class ToolService {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  list(): Promise<Tool[]> {
    return this.#deps.tools.list();
  }

  /** Gives the published version of each tool that has one, by the ID of the tool. */
  async publishedVersions(): Promise<Map<ID, ToolDefinition>> {
    const published = await this.#deps.tools.published();
    return new Map(published.map((definition) => [definition.toolId, definition]));
  }

  findVersion(versionId: ID): Promise<ToolDefinition | null> {
    return this.#deps.tools.findVersion(versionId);
  }

  /** Reads a tool with its versions, newest first. */
  async get(id: ID): Promise<{ tool: Tool; versions: ToolDefinition[] }> {
    const { tools } = this.#deps;
    const tool = await tools.find(id);
    if (!tool) throw notFound('Tool');
    return { tool, versions: await tools.versions(id) };
  }

  findByName(name: string): Promise<Tool | null> {
    return this.#deps.tools.findByName(name);
  }

  /**
   * Saves a new version of a tool, and the tool itself when its name is new.
   * The version stays a draft until {@link publish}.
   * @throws DomainError when a schema is not valid or the tool breaks a floor.
   */
  async saveDraft(
    actor: AuditActor,
    input: { name: string; kind: ToolKind; connectorId: ID | null; spec: ToolSpec },
  ): Promise<ToolDefinition> {
    const { tools, connectors, tx, clock, audit } = this.#deps;
    if (input.kind === 'builtin') throw invalid('kind', 'Built-in tools are part of Escale');
    this.#assertSpec(input.name, input.kind, input.spec);
    if (input.kind === 'http' || input.kind === 'database') {
      const connector = input.connectorId ? await connectors.find(input.connectorId) : null;
      if (connector?.kind !== input.kind) {
        throw invalid('connectorId', `A connector of kind "${input.kind}" is needed`);
      }
    }
    const createdBy = actor.kind === 'staff' ? actor.id : null;
    return tx.withinTx(async () => {
      const existing = await tools.findByName(input.name);
      if (
        existing &&
        (existing.kind !== input.kind || existing.connectorId !== input.connectorId)
      ) {
        throw conflict('Another tool already has this name');
      }
      const now = clock.now();
      const toolId = existing?.id ?? newId();
      if (!existing) {
        const { name, kind } = input;
        const connectorId = kind === 'client' ? null : input.connectorId;
        await tools.insert({ id: toolId, name, kind, connectorId, createdBy }, now);
      }
      const versionId = await tools.insertVersion(toolId, input.spec, createdBy, now);
      const version = (await tools.findVersion(versionId))!;
      await audit.record(
        actor,
        'tool.drafted',
        { kind: 'tool', id: toolId },
        {
          name: input.name,
          version: version.version,
        },
      );
      return version;
    });
  }

  /**
   * Makes a version the one the agents use.
   * @throws DomainError listing every floor the version breaks.
   */
  async publish(actor: AuditActor, toolId: ID, versionId: ID): Promise<ToolDefinition> {
    const { tools, policies, tx, clock, audit } = this.#deps;
    const definition = await tools.findVersion(versionId);
    if (!definition || definition.toolId !== toolId) throw notFound('Tool version');
    if (definition.kind === 'builtin') throw conflict('Built-in tools are published by Escale');
    const resource = definition.dataResourceId
      ? await policies.findResource(definition.dataResourceId)
      : null;
    this.#assertPublishable(definition, resource?.resource.scope ?? null);
    const previous = (await tools.find(toolId))?.publishedVersionId ?? null;
    await tx.withinTx(async () => {
      await tools.publish(toolId, versionId, clock.now());
      await audit.record(
        actor,
        'tool.published',
        { kind: 'tool', id: toolId },
        {
          versionId: { before: previous, after: versionId },
          version: definition.version,
        },
      );
    });
    return (await tools.findVersion(versionId))!;
  }

  /** Turns a tool on or off. Turned off, it disappears for every agent at once. */
  async setEnabled(actor: AuditActor, id: ID, enabled: boolean): Promise<Tool> {
    const { tools, audit, clock } = this.#deps;
    const tool = await tools.find(id);
    if (!tool) throw notFound('Tool');
    if (enabled && !tool.publishedVersionId) throw conflict('Publish a version first');
    await tools.setEnabled(id, enabled, clock.now());
    await audit.record(actor, enabled ? 'tool.enabled' : 'tool.disabled', { kind: 'tool', id });
    return (await tools.find(id))!;
  }

  /** Lists the reasons why a specification could not be published. */
  problemsOf(name: string, kind: ToolKind, spec: ToolSpec): string[] {
    return publicationProblems(name, kind, spec);
  }

  listConnectors(): Promise<ToolConnectorConfig[]> {
    return this.#deps.connectors.list();
  }

  async getConnector(id: ID): Promise<ToolConnectorConfig> {
    const connector = await this.#deps.connectors.find(id);
    if (!connector) throw notFound('Connector');
    return connector;
  }

  /** Creates a connector, with the key that signs its principal assertions. */
  async createConnector(
    actor: AuditActor,
    input: ConnectorInput & { kind: 'http' | 'database' },
  ): Promise<{ connector: ToolConnectorConfig; assertionKey: string }> {
    const { connectors, box, clock, audit } = this.#deps;
    const id = newId();
    const baseUrl = input.kind === 'http' ? assertBaseUrl(input.baseUrl) : null;
    if (input.kind === 'database' && !input.readDatabaseUrl) {
      throw invalid('readDatabaseUrl', 'A database connector needs its read connection');
    }
    const assertionKey = randomBytes(32);
    await connectors.insert(
      {
        id,
        name: input.name,
        kind: input.kind,
        baseUrl,
        allowedHosts: baseUrl ? [hostOf(baseUrl)] : [],
        allowPrivateNetwork: input.allowPrivateNetwork ?? false,
        ...this.#sealSecrets(id, input.kind, {
          credential: input.credential ?? null,
          readDatabaseUrl: input.readDatabaseUrl ?? null,
          writeDatabaseUrl: input.writeDatabaseUrl ?? null,
        }),
        credentialHeader: input.credentialHeader ?? null,
        assertionKeyEncrypted: box.seal(
          assertionKey,
          `tool_connectors.assertion_key_encrypted:${id}`,
        ),
        timeoutMs: input.timeoutMs ?? 10_000,
        active: input.active ?? true,
        createdBy: actor.kind === 'staff' ? actor.id : null,
      },
      clock.now(),
    );
    await audit.record(
      actor,
      'connector.created',
      { kind: 'connector', id },
      {
        name: input.name,
        kind: input.kind,
      },
    );
    const connector = await this.getConnector(id);
    return { connector, assertionKey: assertionKey.toString('base64') };
  }

  /** Changes a connector. Its secrets are written, never read back. */
  async updateConnector(
    actor: AuditActor,
    id: ID,
    input: Partial<ConnectorInput>,
  ): Promise<ToolConnectorConfig> {
    const { connectors, clock, audit } = this.#deps;
    const connector = await this.getConnector(id);
    const { credential, readDatabaseUrl, writeDatabaseUrl, baseUrl, ...values } = input;
    if (readDatabaseUrl === null) throw invalid('readDatabaseUrl', 'It cannot be removed');
    const changes: Partial<ToolConnectorConfig> = {
      ...values,
      ...this.#sealSecrets(id, connector.kind, { credential, readDatabaseUrl, writeDatabaseUrl }),
    };
    if (baseUrl !== undefined && connector.kind === 'http') {
      changes.baseUrl = assertBaseUrl(baseUrl);
      changes.allowedHosts = [hostOf(changes.baseUrl)];
    }
    const given = Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined),
    ) as typeof changes;
    await connectors.update(id, given, clock.now());
    await audit.record(
      actor,
      'connector.updated',
      { kind: 'connector', id },
      diffOf({ ...connector }, given),
    );
    return this.getConnector(id);
  }

  /** Publishes or updates the tools Escale itself provides, at startup. */
  async syncBuiltins(builtins: { name: string; spec: ToolSpec }[]): Promise<void> {
    const { tools, tx, clock } = this.#deps;
    const now = clock.now();
    for (const { name, spec } of builtins) {
      await tx.withinTx(async () => {
        const existing = await tools.findByName(name);
        if (existing && existing.kind !== 'builtin') {
          throw new Error(`The tool name "${name}" is reserved for Escale`);
        }
        const toolId = existing?.id ?? newId();
        if (existing?.publishedVersionId) {
          const current = await tools.findVersion(existing.publishedVersionId);
          if (current && sameSpec(current, spec)) return;
        }
        if (!existing) {
          await tools.insert(
            { id: toolId, name, kind: 'builtin', connectorId: null, createdBy: null },
            now,
          );
        }
        const versionId = await tools.insertVersion(toolId, spec, null, now);
        const enabled = existing?.enabled ?? true;
        await tools.publish(toolId, versionId, now);
        // An upgrade must not turn on a tool the administrator turned off
        if (!enabled) await tools.setEnabled(toolId, false, now);
      });
    }
  }

  #assertSpec(name: string, kind: ToolKind, spec: ToolSpec): void {
    const { schemas } = this.#deps;
    if (spec.inputSchema['type'] !== 'object') {
      throw invalid('inputSchema', 'The input schema must describe an object');
    }
    for (const field of ['inputSchema', 'outputSchema'] as const) {
      const schema = spec[field];
      const problem = schema ? schemas.problemOf(schema) : null;
      if (problem) throw invalid(field, `Not a valid JSON Schema: ${problem}`);
    }
    if (kind === 'http') {
      if (!spec.requestMapping) throw invalid('requestMapping', 'An HTTP tool needs a request');
      const parameters = schemaProperties(spec.inputSchema);
      for (const [, parameter] of spec.requestMapping.path.matchAll(/\{([^}]*)\}/g)) {
        if (!parameter || !(parameter in parameters)) {
          throw invalid('requestMapping', `The path uses an unknown parameter "${parameter}"`);
        }
      }
    }
    if (kind === 'database') {
      const operation = spec.databaseOperation?.operation;
      if (operation === 'query') {
        const problem = this.#deps.queryProblem(spec.sqlText ?? '');
        if (problem) throw invalid('sqlText', problem);
        if (spec.risk !== 'read') throw invalid('risk', 'A saved query only reads');
      } else if (!spec.dataResourceId) {
        throw invalid('databaseOperation', 'Tools on a table are generated by a data policy');
      }
    }
    if (!/^[a-z][a-z0-9_]{2,63}$/.test(name)) {
      throw invalid('name', 'The name must be 3 to 64 lowercase letters, digits or _');
    }
  }

  #assertPublishable(definition: ToolDefinition, scope: 'owned' | 'public' | 'staff' | null): void {
    const problems = publicationProblems(definition.name, definition.kind, definition, scope);
    if (problems.length === 0) return;
    throw new DomainError('invalid', `The tool cannot be published: ${problems.join('. ')}`, {
      reason: 'security_floor',
      fields: Object.fromEntries(
        problems.map((problem, index) => [`problem${index + 1}`, problem]),
      ),
    });
  }

  #sealSecrets(
    id: ID,
    kind: 'http' | 'database',
    input: Pick<ConnectorInput, 'credential' | 'readDatabaseUrl' | 'writeDatabaseUrl'>,
  ): SealedSecrets {
    const seal = (column: string, value: string | null | undefined): Buffer | null | undefined =>
      typeof value === 'string'
        ? this.#deps.box.seal(value, `tool_connectors.${column}:${id}`)
        : value;
    const http = kind === 'http';
    for (const field of ['readDatabaseUrl', 'writeDatabaseUrl'] as const) {
      const value = input[field];
      if (!http && value && !/^postgres(ql)?:\/\//.test(value)) {
        throw invalid(field, 'A PostgreSQL connection string is needed');
      }
    }
    return {
      credentialEncrypted: seal('credential_encrypted', http ? input.credential : null),
      readDatabaseUrlEncrypted: seal(
        'read_database_url_encrypted',
        http ? null : input.readDatabaseUrl,
      ),
      writeDatabaseUrlEncrypted: seal(
        'write_database_url_encrypted',
        http ? null : input.writeDatabaseUrl,
      ),
    } as SealedSecrets;
  }
}

/** Checks the base URL of a connector and removes its last slash. */
function assertBaseUrl(value: string | null | undefined): string {
  const url = value ? URL.parse(value) : null;
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.search ||
    url.hash
  ) {
    throw invalid('baseUrl', 'An HTTP or HTTPS address without credentials or query is needed');
  }
  return url.href.replace(/\/$/, '');
}

/** Host name of a URL, as the egress guard compares it. */
function hostOf(url: string): string {
  return new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

/** Tells whether a stored version still says the same thing as a specification. */
function sameSpec(current: ToolDefinition, spec: ToolSpec): boolean {
  return Object.entries(spec).every(([field, value]) => {
    const stored = current[field as keyof ToolSpec];
    return canonicalJson(stored) === canonicalJson(value);
  });
}
