import { conflict, forbidden, notFound } from './errors.ts';
import type { ID } from './ids.ts';
import type { Principal } from './principal.ts';

export const ACTION_STATUSES = [
  'proposed',
  'confirmed',
  'awaiting_approval',
  'approved',
  'executed',
  'rejected',
  'expired',
  'failed',
] as const;
export type PendingActionStatus = (typeof ACTION_STATUSES)[number];

/** An action stored with its exact arguments until a person decides. */
export interface PendingAction {
  id: ID;
  toolVersionId: ID;
  customerId: ID | null;
  staffId: ID | null;
  apiKeyId: ID | null;
  runId: ID | null;
  ticketId: ID | null;
  status: PendingActionStatus;
  argumentsEncrypted: Buffer | null;
  argumentsHash: Buffer;
  rowHash: Buffer | null;
  needsApproval: boolean;
  needsStepUp: boolean;
  idempotencyKey: string;
  confirmedAt: Date | null;
  approvedBy: ID | null;
  approvedAt: Date | null;
  rejectedReason: string | null;
  executedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
}

const TRANSITIONS: Record<PendingActionStatus, readonly PendingActionStatus[]> = {
  proposed: ['confirmed', 'awaiting_approval', 'rejected', 'expired'],
  confirmed: ['executed', 'failed'],
  awaiting_approval: ['approved', 'rejected', 'expired'],
  approved: ['executed', 'failed'],
  executed: [],
  rejected: [],
  expired: [],
  failed: [],
};

/** Tells whether an action has reached its end, after which its arguments are deleted. */
export function isFinal(status: PendingActionStatus): boolean {
  return TRANSITIONS[status].length === 0;
}

/** Tells whether the principal is the one who asked for the action. */
export function isRequester(action: PendingAction, principal: Principal): boolean {
  switch (principal.kind) {
    case 'customer':
      return action.customerId === principal.id;
    case 'staff':
      return action.staffId === principal.id;
    case 'api_key':
      return action.apiKeyId === principal.id;
    case 'visitor':
      // A visitor has no row to point to: the run in their sealed conversation is checked instead
      return action.customerId === null && action.staffId === null && action.apiKeyId === null;
  }
}

/**
 * Checks that an action can move to a status.
 * @throws DomainError when the state or the expiry forbids it.
 */
export function assertTransition(action: PendingAction, to: PendingActionStatus, now: Date): void {
  if (!TRANSITIONS[action.status].includes(to)) {
    throw conflict(`This action is already ${action.status.replace('_', ' ')}`, action.status);
  }
  if (to !== 'expired' && action.status !== 'confirmed' && action.status !== 'approved') {
    if (action.expiresAt <= now) throw conflict('This action has expired', 'expired');
  }
}

/**
 * Checks the requester's confirmation and gives the status that follows it.
 * @throws DomainError when the principal is not the requester or the action cannot be confirmed.
 */
export function confirmedStatus(
  action: PendingAction,
  principal: Principal,
  now: Date,
): 'confirmed' | 'awaiting_approval' {
  if (!isRequester(action, principal)) throw notFound('Action');
  const next = action.needsApproval ? 'awaiting_approval' : 'confirmed';
  assertTransition(action, next, now);
  return next;
}

/**
 * Checks that a staff member may decide on an action that waits for an approval.
 * @throws DomainError when the staff member asked for it, or it does not wait for an approval.
 */
export function assertDecision(
  action: PendingAction,
  staffId: ID,
  to: 'approved' | 'rejected',
  now: Date,
): void {
  if (action.staffId === staffId) throw forbidden('You cannot decide on your own request');
  if (action.status !== 'awaiting_approval') {
    throw conflict('This action does not wait for an approval', action.status);
  }
  assertTransition(action, to, now);
}

export interface ActionChange {
  field: string;
  before: unknown;
  after: unknown;
}

/** What the requester sees and agrees to, rendered by Escale and never by the model. */
export interface ActionCard {
  id: ID;
  toolName: string;
  title: string;
  body: string;
  details: { label: string; value: string }[];
  changes: ActionChange[];
  risk: 'read' | 'write' | 'destructive';
  status: PendingActionStatus;
  needsApproval: boolean;
  needsStepUp: boolean;
  ticketId: ID | null;
  requestedBy: 'visitor' | 'customer' | 'staff' | 'api_key';
  rejectedReason: string | null;
  expiresAt: Date;
  createdAt: Date;
}
