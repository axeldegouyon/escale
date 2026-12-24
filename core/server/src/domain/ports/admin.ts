import type { ID } from '../ids.ts';
import type { Page, PageRequest } from '../page.ts';
import type { TicketTimes } from '../report.ts';
import type { EmailSettings, HostSettings, Settings, ThemeSettings } from '../settings.ts';

export interface SettingsRepository {
  /** Creates the rows of a new installation; an existing one is left as it is. */
  ensure(
    initial: { publicBaseUrl: string | null; corsAllowedOrigins: string[] },
    now: Date,
  ): Promise<void>;
  general(): Promise<Settings>;
  email(): Promise<EmailSettings>;
  host(): Promise<HostSettings>;
  theme(): Promise<ThemeSettings>;
  updateGeneral(changes: Partial<Settings>, staffId: ID | null, now: Date): Promise<void>;
  updateEmail(changes: Partial<EmailSettings>, staffId: ID | null, now: Date): Promise<void>;
  updateHost(changes: Partial<HostSettings>, staffId: ID | null, now: Date): Promise<void>;
  updateTheme(changes: Partial<ThemeSettings>, staffId: ID | null, now: Date): Promise<void>;
}

/** Settings that the operator set in the environment: nobody changes them in the admin app. */
export interface ManagedSettings {
  /** @returns the variable that sets each field of an area, under its name in the API. */
  managedFields(area: 'general' | 'email' | 'host'): Readonly<Record<string, string>>;
}

export type AuditActorKind = 'visitor' | 'customer' | 'staff' | 'api_key' | 'agent' | 'system';

export interface AuditEntry {
  id: ID;
  actorKind: AuditActorKind;
  actorId: ID | null;
  runId: ID | null;
  actorLabel: string | null;
  action: string;
  targetKind: string | null;
  targetId: ID | null;
  changes: unknown;
  createdAt: Date;
}

export interface ToolCallEntry {
  id: ID;
  toolVersionId: ID;
  runId: ID | null;
  pendingActionId: ID | null;
  audience: string;
  principalKind: string;
  principalId: ID | null;
  argumentsRedacted: Record<string, unknown>;
  argumentsHash: Buffer;
  outcome: 'succeeded' | 'refused' | 'pending' | 'failed';
  refusedBy: string | null;
  connectorStatus: number | null;
  durationMs: number;
  test: boolean;
  createdAt: Date;
}

export interface ToolCallView extends Omit<ToolCallEntry, 'argumentsHash'> {
  toolName: string;
  toolVersion: number;
}

export interface AuditFilter {
  actorId?: ID;
  action?: string;
  targetId?: ID;
}

export interface ToolCallFilter {
  customerId?: ID;
  toolName?: string;
  outcome?: ToolCallEntry['outcome'];
  runIds?: ID[];
}

/** The append-only trail: nothing here updates or deletes. */
export interface AuditLog {
  append(entry: AuditEntry): Promise<void>;
  appendToolCall(entry: ToolCallEntry): Promise<void>;
  list(filter: AuditFilter, page: PageRequest): Promise<Page<AuditEntry>>;
  listToolCalls(filter: ToolCallFilter, page: PageRequest): Promise<Page<ToolCallView>>;
}

/** Daily figures without identity. */
export interface CounterRepository {
  add(metric: string, dimension: string, value?: number): Promise<void>;
  /** Records something that counts once per month. @returns false when it was already there. */
  oncePerMonth(metric: string, dimension: string): Promise<boolean>;
  sum(metric: string, from: string, to: string): Promise<{ dimension: string; value: number }[]>;
}

export interface ReportRepository {
  /** Median and 90th percentile of the tickets created in a period. */
  ticketTimes(from: string, to: string): Promise<TicketTimes[]>;
}
