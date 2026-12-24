import type {
  DataPolicy,
  DataResource,
  DataResourceInput,
  SchemaSnapshot,
} from '../data-policy.ts';
import type { Conversation } from '../conversation.ts';
import type { ID } from '../ids.ts';
import type { Page, PageRequest } from '../page.ts';
import type { ActionChange, PendingAction, PendingActionStatus } from '../pending-action.ts';
import type { Audience, Principal } from '../principal.ts';
import type { Tool, ToolDefinition, ToolKind, ToolSpec } from '../tool.ts';

export interface ToolConnectorConfig {
  id: ID;
  name: string;
  kind: 'http' | 'database';
  baseUrl: string | null;
  allowedHosts: string[];
  allowPrivateNetwork: boolean;
  credentialEncrypted: Buffer | null;
  credentialHeader: string | null;
  readDatabaseUrlEncrypted: Buffer | null;
  writeDatabaseUrlEncrypted: Buffer | null;
  publishedPolicyId: ID | null;
  assertionKeyEncrypted: Buffer;
  timeoutMs: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConnectorRepository {
  list(): Promise<ToolConnectorConfig[]>;
  find(id: ID): Promise<ToolConnectorConfig | null>;
  insert(
    connector: Omit<ToolConnectorConfig, 'createdAt' | 'updatedAt' | 'publishedPolicyId'> & {
      createdBy: ID | null;
    },
    now: Date,
  ): Promise<void>;
  update(id: ID, changes: Partial<ToolConnectorConfig>, now: Date): Promise<void>;
}

export interface DataPolicyRepository {
  list(connectorId: ID): Promise<DataPolicy[]>;
  find(id: ID): Promise<DataPolicy | null>;
  findResource(id: ID): Promise<{ policy: DataPolicy; resource: DataResource } | null>;
  /** The published policy of a connector, if any. */
  published(connectorId: ID): Promise<DataPolicy | null>;
  insert(
    policy: Pick<
      DataPolicy,
      'connectorId' | 'customerTable' | 'customerKeyColumn' | 'schemaSnapshot'
    > & {
      resources: DataResourceInput[];
      createdBy: ID | null;
    },
    now: Date,
  ): Promise<ID>;
  publish(policy: DataPolicy, now: Date): Promise<void>;
}

export interface ToolRepository {
  list(): Promise<Tool[]>;
  find(id: ID): Promise<Tool | null>;
  findByName(name: string): Promise<Tool | null>;
  insert(
    tool: { id: ID; name: string; kind: ToolKind; connectorId: ID | null; createdBy: ID | null },
    now: Date,
  ): Promise<void>;
  setEnabled(id: ID, enabled: boolean, now: Date): Promise<void>;
  versions(toolId: ID): Promise<ToolDefinition[]>;
  findVersion(versionId: ID): Promise<ToolDefinition | null>;
  insertVersion(toolId: ID, spec: ToolSpec, createdBy: ID | null, now: Date): Promise<ID>;
  publish(toolId: ID, versionId: ID, now: Date): Promise<void>;
  /** The version in use of every tool that is enabled and whose connector is active. */
  published(): Promise<ToolDefinition[]>;
}

export interface PendingActionRepository {
  insert(action: PendingAction): Promise<void>;
  find(id: ID): Promise<PendingAction | null>;
  /** Reads the row and keeps it locked until the end of the transaction. */
  lock(id: ID): Promise<PendingAction | null>;
  update(id: ID, changes: Partial<PendingAction>): Promise<void>;
  list(
    filter: { status?: PendingActionStatus; ticketId?: ID },
    page: PageRequest,
  ): Promise<Page<PendingAction>>;
}

export interface SchemaIntrospector {
  /** Reads the host's schema and what each role of the connector can do; never a row. */
  snapshot(connector: ToolConnectorConfig): Promise<SchemaSnapshot>;
}

export interface PrincipalAssertions {
  /** Signs who asks, for whom and with which tool, so the host can enforce its own rules. */
  sign(
    principal: Principal,
    toolName: string,
    connector: ToolConnectorConfig,
    conversationId: ID | null,
  ): Promise<string>;
}

export interface ConnectorCall {
  definition: ToolDefinition;
  args: Record<string, unknown>;
  principal: Principal;
  audience: Audience;
  /** Same value for every try of one confirmed action. */
  idempotencyKey: string | null;
  /** Hash of the rows as the requester saw them on the card. */
  rowHash: Buffer | null;
  /** Live conversation, when there is one; the built-in tools read and change it. */
  conversation: Conversation | null;
  collectionIds: ID[];
  ticketId: ID | null;
  runId: ID | null;
  /** Set by the test bench, to see what is sent; the secrets must be masked first. */
  trace?: (request: unknown) => void;
}

export interface ConnectorResult {
  data: unknown;
  status: number | null;
  /** True when the result holds text that others wrote. */
  untrusted: boolean;
}

/** What an action would change, read before the requester decides. */
export interface ConnectorPreview {
  changes: ActionChange[];
  rowHash: Buffer | null;
}

/** How a tool runs. */
export interface ToolConnector {
  invoke(call: ConnectorCall): Promise<ConnectorResult>;
  /** Only the connectors that can read the current values offer a preview. */
  preview?(call: ConnectorCall): Promise<ConnectorPreview>;
  /** Stands in for a call during a preview or a simulation. @returns `null` when it cannot. */
  rehearse?(call: ConnectorCall): Promise<ConnectorResult | null>;
}

export type ConnectorFailure = 'not_found' | 'rejected' | 'changed' | 'unavailable' | 'outdated';

/** A call that did not succeed, with a message the agent may repeat. */
export class ConnectorError extends Error {
  readonly failure: ConnectorFailure;
  readonly status: number | null;

  constructor(
    failure: ConnectorFailure,
    message: string,
    status: number | null = null,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = 'ConnectorError';
    this.failure = failure;
    this.status = status;
  }
}
