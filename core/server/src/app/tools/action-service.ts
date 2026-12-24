import { randomUUID } from 'node:crypto';
import { DomainError, notFound } from '../../domain/errors.ts';
import type { EventPublisher } from '../../domain/ports/platform.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type { Job } from '../../domain/job.ts';
import { canonicalJson } from '../../domain/json.ts';
import type { Page, PageRequest } from '../../domain/page.ts';
import {
  assertDecision,
  assertTransition,
  confirmedStatus,
  isFinal,
  isRequester,
  type PendingAction,
  type PendingActionStatus,
} from '../../domain/pending-action.ts';
import type { Clock, JobQueue, SecretBox, UnitOfWork } from '../../domain/ports/platform.ts';
import type { PendingActionRepository } from '../../domain/ports/tools.ts';
import type { Principal, StaffPrincipal } from '../../domain/principal.ts';
import type { SettingsReader } from '../admin/settings-reader.ts';
import type { JobHandler } from '../jobs/job-runner.ts';
import { auditActor, SYSTEM, type AuditService } from './audit-service.ts';

/** Longest time an action can run; past it, its outcome is unknown. */
const EXECUTION_MS = 5 * 60_000;

/** Hash of the arguments: it proves that what runs is what was shown. */
export function hashArguments(args: Record<string, unknown>, box: SecretBox): Buffer {
  return box.hash(canonicalJson(args), 'arguments');
}

export interface ActionOptions {
  /** Days a confirmed action may wait for the approval of a person. */
  approvalDays: number;
}

interface Dependencies {
  actions: PendingActionRepository;
  tx: UnitOfWork;
  jobs: JobQueue;
  box: SecretBox;
  settings: SettingsReader;
  audit: AuditService;
  events: EventPublisher;
  clock: Clock;
}

/** Keeps the actions that wait for a person, and the only ways out of each state. */
export class ActionService implements JobHandler {
  readonly #deps: Dependencies;
  readonly #options: ActionOptions;

  constructor(dependencies: Dependencies, options: ActionOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  /** Stores an action with its exact arguments, sealed, until the requester decides. */
  async propose(input: {
    toolVersionId: ID;
    principal: Principal;
    args: Record<string, unknown>;
    runId: ID | null;
    ticketId: ID | null;
    rowHash: Buffer | null;
    needsApproval: boolean;
    needsStepUp: boolean;
    /** True when the requester is not in a chat: the action then waits for days. */
    offline: boolean;
  }): Promise<PendingAction> {
    const { actions, box, clock, settings, jobs, tx } = this.#deps;
    const { principal, args } = input;
    const id = newId();
    const now = clock.now();
    const { actionTtlMinutes } = await settings.current();
    // A program cannot confirm for a person: its actions wait for the staff at once
    const byKey = principal.kind === 'api_key';
    const waitsForDays = byKey || input.offline;
    const action: PendingAction = {
      id,
      toolVersionId: input.toolVersionId,
      customerId: principal.kind === 'customer' ? principal.id : null,
      staffId: principal.kind === 'staff' ? principal.id : null,
      apiKeyId: principal.kind === 'api_key' ? principal.id : null,
      runId: input.runId,
      ticketId: input.ticketId,
      status: byKey ? 'awaiting_approval' : 'proposed',
      argumentsEncrypted: box.seal(JSON.stringify(args), context(id)),
      argumentsHash: hashArguments(args, box),
      rowHash: input.rowHash,
      needsApproval: byKey || input.needsApproval,
      needsStepUp: input.needsStepUp,
      idempotencyKey: randomUUID(),
      confirmedAt: null,
      approvedBy: null,
      approvedAt: null,
      rejectedReason: null,
      executedAt: null,
      expiresAt: new Date(
        now.getTime() +
          (waitsForDays ? this.#options.approvalDays * 86_400_000 : actionTtlMinutes * 60_000),
      ),
      createdAt: now,
    };
    await tx.withinTx(async () => {
      await actions.insert(action);
      await jobs.enqueue({
        kind: 'action.expire',
        payload: { actionId: id },
        runAt: action.expiresAt,
      });
      if (byKey) await this.#announceWaiting(action, now);
    });
    return action;
  }

  /**
   * Reads an action for its requester or for staff.
   * @throws DomainError when it does not exist or belongs to someone else.
   */
  async get(principal: Principal, id: ID): Promise<PendingAction> {
    const action = await this.#deps.actions.find(id);
    const allowed = action && (principal.kind === 'staff' || isRequester(action, principal));
    if (!allowed) throw notFound('Action');
    return action;
  }

  find(id: ID): Promise<PendingAction | null> {
    return this.#deps.actions.find(id);
  }

  list(
    filter: { status?: PendingActionStatus; ticketId?: ID },
    page: PageRequest,
  ): Promise<Page<PendingAction>> {
    return this.#deps.actions.list(filter, page);
  }

  /**
   * Opens the stored arguments of an action.
   * @returns `null` once the action has ended and they are deleted.
   * @throws DomainError when they are not the ones that were shown.
   */
  argumentsOf(action: PendingAction): Record<string, unknown> | null {
    const { box } = this.#deps;
    if (!action.argumentsEncrypted) return null;
    const plain = box.open(action.argumentsEncrypted, context(action.id)).toString();
    const args = JSON.parse(plain) as Record<string, unknown>;
    if (!hashArguments(args, box).equals(action.argumentsHash)) {
      throw new DomainError('conflict', 'The arguments of this action have changed');
    }
    return args;
  }

  /**
   * Records the requester's confirmation. It works once, on one instance.
   * @param ticketId ticket that carries the action while it waits for an approval.
   * @returns the action, either ready to run or waiting for an approval.
   */
  async confirm(principal: Principal, id: ID, ticketId: ID | null = null): Promise<PendingAction> {
    const { clock, audit, jobs } = this.#deps;
    return this.#change(id, async (action) => {
      const now = clock.now();
      const status = confirmedStatus(action, principal, now);
      const waits = status === 'awaiting_approval';
      const expiresAt = new Date(
        now.getTime() + (waits ? this.#options.approvalDays * 86_400_000 : EXECUTION_MS),
      );
      await audit.record(
        auditActor(principal),
        'action.confirmed',
        { kind: 'action', id },
        null,
        action.runId,
      );
      await jobs.enqueue({ kind: 'action.expire', payload: { actionId: id }, runAt: expiresAt });
      const changes = {
        status,
        confirmedAt: now,
        expiresAt,
        ticketId: ticketId ?? action.ticketId,
      } as const;
      if (waits) {
        await this.#announceWaiting({ id, ticketId: changes.ticketId }, now);
      }
      return changes;
    });
  }

  /** Records that the requester does not want the action. */
  async cancel(principal: Principal, id: ID): Promise<PendingAction> {
    return this.#change(id, async (action) => {
      if (!isRequester(action, principal)) throw notFound('Action');
      assertTransition(action, 'rejected', this.#deps.clock.now());
      return this.#rejected(action, principal, 'cancelled');
    });
  }

  /** Records a staff approval. The action is then ready to run. */
  async approve(staff: StaffPrincipal, id: ID): Promise<PendingAction> {
    const { clock, audit, jobs } = this.#deps;
    return this.#change(id, async (action) => {
      const now = clock.now();
      assertDecision(action, staff.id, 'approved', now);
      await audit.record(auditActor(staff), 'action.approved', { kind: 'action', id });
      const expiresAt = new Date(now.getTime() + EXECUTION_MS);
      await jobs.enqueue({ kind: 'action.expire', payload: { actionId: id }, runAt: expiresAt });
      return { status: 'approved', approvedBy: staff.id, approvedAt: now, expiresAt };
    });
  }

  /** Records a staff refusal. */
  async reject(staff: StaffPrincipal, id: ID, reason: string): Promise<PendingAction> {
    return this.#change(id, async (action) => {
      assertDecision(action, staff.id, 'rejected', this.#deps.clock.now());
      return this.#rejected(action, staff, reason);
    });
  }

  /** Takes back an action of an agent that the requester has not seen. */
  async withdraw(staff: StaffPrincipal, id: ID, reason: string): Promise<PendingAction> {
    return this.#change(id, async (action) => {
      assertTransition(action, 'rejected', this.#deps.clock.now());
      return this.#rejected(action, staff, reason);
    });
  }

  /** Records how an action ended, and deletes its arguments. */
  async finish(id: ID, succeeded: boolean, toolName: string): Promise<PendingAction> {
    const { clock, events } = this.#deps;
    return this.#change(id, async (action) => {
      const status = succeeded ? 'executed' : 'failed';
      const now = clock.now();
      assertTransition(action, status, now);
      await events.publish([
        {
          name: 'action.executed',
          occurredAt: now,
          data: {
            actionId: id,
            toolName,
            status,
            ...(action.ticketId ? { ticketId: action.ticketId } : {}),
          },
        },
      ]);
      return { status, executedAt: now };
    });
  }

  /** Ends the actions nobody decided on, and the ones an instance left behind when it stopped. */
  async handle(job: Job): Promise<void> {
    const { actions, tx, clock, audit } = this.#deps;
    const id = job.payload['actionId'] as ID;
    await tx.withinTx(async () => {
      const action = await actions.lock(id);
      // The expiry moves when an action is confirmed: a later job then takes care of it
      if (!action || isFinal(action.status) || action.expiresAt > clock.now()) return;
      const status =
        action.status === 'proposed' || action.status === 'awaiting_approval'
          ? 'expired'
          : 'failed';
      await actions.update(id, { status, argumentsEncrypted: null });
      await audit.record(SYSTEM, `action.${status}`, { kind: 'action', id });
    });
  }

  /** Tells the staff that an action needs one of them. */
  async #announceWaiting(
    { id, ticketId }: Pick<PendingAction, 'id' | 'ticketId'>,
    occurredAt: Date,
  ): Promise<void> {
    const data = { actionId: id, ...(ticketId ? { ticketId } : {}) };
    await this.#deps.events.publish([{ name: 'action.awaiting_approval', occurredAt, data }]);
  }

  async #rejected(
    action: PendingAction,
    principal: Principal,
    reason: string,
  ): Promise<Partial<PendingAction>> {
    const { audit, events, clock } = this.#deps;
    await audit.record(
      auditActor(principal),
      'action.rejected',
      { kind: 'action', id: action.id },
      null,
      action.runId,
    );
    await events.publish([
      {
        name: 'action.rejected',
        occurredAt: clock.now(),
        data: {
          actionId: action.id,
          status: 'rejected',
          ...(action.ticketId ? { ticketId: action.ticketId } : {}),
        },
      },
    ]);
    return { status: 'rejected', rejectedReason: reason };
  }

  /** Applies a change under a lock, so two clicks or two instances never both succeed. */
  async #change(
    id: ID,
    decide: (action: PendingAction) => Promise<Partial<PendingAction>>,
  ): Promise<PendingAction> {
    const { actions, tx } = this.#deps;
    return tx.withinTx(async () => {
      const action = await actions.lock(id);
      if (!action) throw notFound('Action');
      const changes = await decide(action);
      const status = changes.status ?? action.status;
      const cleared = isFinal(status) ? { argumentsEncrypted: null } : {};
      await actions.update(id, { ...changes, ...cleared });
      return { ...action, ...changes, ...cleared };
    });
  }
}

/** Context the arguments of an action are sealed with. */
function context(id: ID): string {
  return `pending_actions.arguments_encrypted:${id}`;
}
