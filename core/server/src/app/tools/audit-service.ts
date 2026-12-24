import { newId, type ID } from '../../domain/ids.ts';
import type { Page, PageRequest } from '../../domain/page.ts';
import type {
  AuditActorKind,
  AuditEntry,
  AuditFilter,
  AuditLog,
  ToolCallEntry,
  ToolCallFilter,
  ToolCallView,
} from '../../domain/ports/admin.ts';
import type { Clock } from '../../domain/ports/platform.ts';
import type { Principal } from '../../domain/principal.ts';

export interface AuditActor {
  kind: AuditActorKind;
  id: ID | null;
  label: string | null;
}

export const SYSTEM: AuditActor = { kind: 'system', id: null, label: null };

/** Describes a principal for the trail. Customers stay an ID, so an erasure leaves no name behind. */
export function auditActor(principal: Principal): AuditActor {
  return {
    kind: principal.kind,
    id: principal.kind === 'visitor' ? null : principal.id,
    label: principal.kind === 'staff' || principal.kind === 'api_key' ? principal.name : null,
  };
}

/** Lists the fields that changed, with their values, except the secret ones. */
export function diffOf(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(after)) {
    if (value === undefined || JSON.stringify(value) === JSON.stringify(before[field])) continue;
    changes[field] = field.endsWith('Encrypted')
      ? 'changed'
      : { before: before[field] ?? null, after: value };
  }
  return changes;
}

/** Writes and reads the trail of who did what, people and agents alike. */
export class AuditService {
  readonly #log: AuditLog;
  readonly #clock: Clock;

  constructor(log: AuditLog, clock: Clock) {
    this.#log = log;
    this.#clock = clock;
  }

  /** Records an action. The changes must not hold a secret value. */
  async record(
    actor: AuditActor,
    action: string,
    target: { kind: string; id?: ID | null } | null = null,
    changes: unknown = null,
    runId: ID | null = null,
  ): Promise<void> {
    await this.#log.append({
      id: newId(),
      actorKind: actor.kind,
      actorId: actor.id,
      actorLabel: actor.label,
      runId,
      action,
      targetKind: target?.kind ?? null,
      targetId: target?.id ?? null,
      changes,
      createdAt: this.#clock.now(),
    });
  }

  /** Records a tool call and its outcome, never its result. */
  async recordToolCall(call: Omit<ToolCallEntry, 'id' | 'createdAt'>): Promise<void> {
    await this.#log.appendToolCall({ ...call, id: newId(), createdAt: this.#clock.now() });
  }

  list(filter: AuditFilter, page: PageRequest): Promise<Page<AuditEntry>> {
    return this.#log.list(filter, page);
  }

  listToolCalls(filter: ToolCallFilter, page: PageRequest): Promise<Page<ToolCallView>> {
    return this.#log.listToolCalls(filter, page);
  }
}
